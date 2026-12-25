// Package retention drives the recurring "come back and watch something" push.
//
// Every user carries their own randomised schedule in retention_push_state
// (default gap 1-3h). A sweep runs on a short tick, claims whoever is due,
// rolls each claimed user forward by a fresh random gap, and fans the
// notification out over FCM with a deep link into the Channels tab.
//
// The randomisation is the point: a fixed cron would push the whole user base
// at the same instant (a delivery spike, and an obviously robotic cadence for
// the user), whereas per-user jitter spreads the load continuously and makes
// each person's notifications land at varying times of day.
//
// The nudge names the real thing. The claim query resolves each user's most
// recently active unmuted channel and its newest post, so the notification says
// which channel it is and what landed there, carries that post's thumbnail, and
// deep-links to that channel rather than a generic tab. The evergreen pool below
// is the fallback for a user with nothing new, and even that links to a channel
// they actually belong to.
//
// This replaced a purely time-driven, content-blind version whose measured open
// rate was 2.17%.
package retention

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

const (
	// tickInterval is how often the sweep looks for due users. It is much
	// shorter than the push gap so users fire close to their scheduled minute
	// without the sweep itself being expensive (one indexed query per tick).
	tickInterval = 2 * time.Minute

	// batchLimit caps how many users a single sweep claims. It bounds both the
	// row lock held by one statement and the FCM fan-out per tick; anyone left
	// over is simply picked up by the next tick.
	batchLimit = 500

	// ChannelsLink is the last-resort deep link: the bare Channels tab, used only
	// when a user has no channel at all to point at. Prefer channelLink().
	//
	// Note this is a poor landing on shipped builds — AppLinkRouter pushes a
	// SECOND ChatsScreen over the shell rather than selecting the tab, because
	// nothing plumbs tab selection from a notification tap yet. A per-channel
	// link avoids that entirely by opening a real destination.
	ChannelsLink = "bytebox://channels"

	// previewMax is how much of a post body fits usefully on one tray line.
	previewMax = 120
)

// channelLink is the deep link for one channel. "/channels/<id>" is understood
// by every build in production (it shipped in 1.2.1/vc64) and lands on the
// channel view, so the server can start sending it today with no app release.
func channelLink(id uuid.UUID) string {
	return "/channels/" + id.String()
}

// copyVariant is one line of notification copy. The sweep rotates through the
// pool so a user never sees the same wording twice in a row.
type copyVariant struct {
	Title string
	Body  string
}

// variants is the copy pool. Order matters only in that last_variant indexes
// into it; adding lines is safe, and removing them is safe because the index is
// taken modulo the pool size at read time.
var variants = []copyVariant{
	{"New videos are up 🎬", "Tap to see what's new in your channels."},
	{"Something new to watch", "Your channels have fresh posts waiting."},
	{"Free right now? 🍿", "Catch up on the latest in Channels."},
	{"Your channels have updates", "Take a look at what landed today."},
	{"Ready for a quick watch?", "New posts are waiting in Channels."},
	{"Don't miss today's posts 🎬", "Open ByteBox and check your channels."},
	{"Fresh in Channels", "Something new is waiting for you."},
	{"Time for a break? 🍿", "See what's new in your channels."},
}

// Scheduler owns the retention sweep. push may be nil when FCM is unconfigured,
// in which case the sweep does nothing at all (there is no inbox fallback: a
// retention nudge is a push or it is nothing, and writing one to the inbox would
// bury the notifications the user actually cares about).
type Scheduler struct {
	st        *store.Store
	push      *push.Sender
	log       *slog.Logger
	publicAPI string
}

// publicAPI is the externally reachable API origin (PUBLIC_API_URL), used only
// to build thumbnail URLs. It must be public because FCM fetches the image
// server-side and cannot present an Authorization header.
func New(st *store.Store, sender *push.Sender, log *slog.Logger, publicAPI string) *Scheduler {
	return &Scheduler{st: st, push: sender, log: log, publicAPI: strings.TrimRight(publicAPI, "/")}
}

// posterURL is the public thumbnail for a post, or "" when there isn't one to
// show. Private channels never resolve: the endpoint is public by necessity, so
// it is scoped to visibility = 'public' in SQL and the sweep mirrors that check
// here to avoid pointing FCM at a URL that will 404.
func (s *Scheduler) posterURL(chID, postID uuid.UUID, channelPublic bool) string {
	if s.publicAPI == "" || !channelPublic || chID == uuid.Nil || postID == uuid.Nil {
		return ""
	}
	// still=1: Android does not render the animated preview.webp as a big
	// picture, so ask for the frozen frame.
	return s.publicAPI + "/v1/channels/" + chID.String() + "/posts/" + postID.String() + "/poster?still=1"
}

// nudge is one distinct notification the sweep will send, plus the tokens it
// goes to. Users who share a nudge share an FCM call.
type nudge struct {
	title    string
	body     string
	link     string
	imageURL string
	// channelTitle rides in the push data payload so a client can render the
	// route (which channel this is about) without another server change. Safe
	// per bucket: the nudgeKey includes link, which embeds the channel id, so
	// one bucket never spans two channels.
	channelTitle string
	fresh        bool
	tokens       []string
}

// Start runs the sweep on a ticker until ctx is cancelled. Safe to run from more
// than one process: claims are row-locked with SKIP LOCKED, so concurrent
// sweeps split the batch instead of double-sending.
func (s *Scheduler) Start(ctx context.Context) {
	if s.push == nil {
		s.log.Warn("retention: FCM unconfigured, retention pushes disabled")
		return
	}
	go func() {
		t := time.NewTicker(tickInterval)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.sweep(ctx)
			}
		}
	}()
	s.log.Info("retention scheduler started", "tick", tickInterval, "batch", batchLimit)
}

// sweepParams are the live config values after clamping.
type sweepParams struct {
	minMinutes int32
	maxMinutes int32
	dailyCap   int32
	quietStart int32
	quietEnd   int32
	timezone   string
}

// clampConfig turns the admin-editable config into values that cannot break the
// scheduler. The important one is min <= max: an inverted range would make the
// SQL roll next_push_at into the past, which would turn the sweep into a hot
// loop pushing the same users every tick.
func clampConfig(c db.AppConfig) sweepParams {
	p := sweepParams{
		minMinutes: c.RetentionMinMinutes,
		maxMinutes: c.RetentionMaxMinutes,
		dailyCap:   c.RetentionDailyCap,
		quietStart: c.RetentionQuietStart,
		quietEnd:   c.RetentionQuietEnd,
		timezone:   c.RetentionTimezone,
	}
	if p.minMinutes < 1 {
		p.minMinutes = 1
	}
	if p.maxMinutes < p.minMinutes {
		p.maxMinutes = p.minMinutes
	}
	if p.dailyCap < 1 {
		p.dailyCap = 1
	}
	// Out-of-range quiet hours disable the window rather than corrupting the
	// slot maths (start == end is the "no quiet window" signal in SQL).
	if p.quietStart < 0 || p.quietStart > 23 || p.quietEnd < 0 || p.quietEnd > 23 {
		p.quietStart, p.quietEnd = 0, 0
	}
	if p.timezone == "" {
		p.timezone = "UTC"
	} else if _, err := time.LoadLocation(p.timezone); err != nil {
		// An unknown zone name would make Postgres error on every sweep.
		p.timezone = "UTC"
	}
	return p
}

func (s *Scheduler) sweep(ctx context.Context) {
	cfg, err := s.st.Q.GetAppConfig(ctx)
	if err != nil {
		s.log.Warn("retention: config load failed", "err", err)
		return
	}
	if !cfg.RetentionPushEnabled {
		return
	}
	p := clampConfig(cfg)

	claimed, err := s.st.Q.ClaimDueRetentionPushes(ctx, db.ClaimDueRetentionPushesParams{
		MinMinutes: p.minMinutes,
		MaxMinutes: p.maxMinutes,
		Tz:         p.timezone,
		QuietStart: p.quietStart,
		QuietEnd:   p.quietEnd,
		Variants:   int32(len(variants)),
		DailyCap:   p.dailyCap,
		Lim:        batchLimit,
	})
	if err != nil {
		s.log.Warn("retention: claim failed", "err", err)
		return
	}
	if len(claimed) == 0 {
		return
	}

	// Decide each claimed user's notification, then bucket users by the notification
	// itself. Two users looking at the same new post share one FCM call, so the
	// sweep still costs a handful of calls even though the copy is now per-content.
	//
	// The grouping key has to include the link and image, not just the text: two
	// channels can carry identically-worded posts and must not be merged into one
	// send that deep-links half the recipients into the wrong channel.
	type nudgeKey struct {
		title, body, link, imageURL string
	}
	keyOf := make(map[uuid.UUID]nudgeKey, len(claimed))
	nudges := make(map[nudgeKey]*nudge, 16)
	userIDs := make([]uuid.UUID, 0, len(claimed))

	for _, c := range claimed {
		var k nudgeKey
		fresh := c.PostIsFresh && c.PostID != uuid.Nil && c.ChannelTitle != ""
		if fresh {
			// Name the channel, quote the post, show its thumbnail.
			k = nudgeKey{
				title:    c.ChannelTitle,
				body:     push.Preview(c.PostBody, previewMax),
				link:     channelLink(c.ChannelID),
				imageURL: s.posterURL(c.ChannelID, c.PostID, c.ChannelPublic),
			}
		} else {
			// Nothing new for this user: fall back to the evergreen pool, but still
			// land them in a real channel when they have one — and NAME it. The
			// generic pool title ("New videos are up 🎬") was the one notification
			// in the product with no route at all: a user couldn't tell which
			// channel it was about, which reads as spam next to Telegram's
			// channel-titled trays. Title = channel name, variant text stays as
			// the body. The pool title survives only for users with no channel,
			// where there is genuinely no route to show.
			idx := int(c.LastVariant)
			if idx < 0 || idx >= len(variants) {
				idx = 0 // pool shrank since the row was written
			}
			title, link := variants[idx].Title, ChannelsLink
			if c.ChannelID != uuid.Nil {
				link = channelLink(c.ChannelID)
				if c.ChannelTitle != "" {
					title = c.ChannelTitle
				}
			}
			k = nudgeKey{title: title, body: variants[idx].Body, link: link}
		}
		if _, ok := nudges[k]; !ok {
			nudges[k] = &nudge{title: k.title, body: k.body, link: k.link, imageURL: k.imageURL,
				channelTitle: c.ChannelTitle, fresh: fresh}
		}
		keyOf[c.UserID] = k
		userIDs = append(userIDs, c.UserID)
	}

	rows, err := s.st.Q.ListDeviceTokensForUsers(ctx, userIDs)
	if err != nil {
		s.log.Warn("retention: token load failed", "err", err)
		return
	}
	for _, row := range rows {
		k, ok := keyOf[row.UserID]
		if !ok {
			continue
		}
		nudges[k].tokens = append(nudges[k].tokens, row.Token)
	}

	var sent, failed, freshSent int
	var dead []string
	reasons := map[string]int{}
	for _, n := range nudges {
		if len(n.tokens) == 0 {
			continue
		}
		// SendChannelPost (not SendToAllRich) targets the "posts" notification
		// channel and high priority, so the nudge peeks as a banner the moment a
		// build declares that channel. Builds that don't fall back to FCM's
		// default channel, so this is safe for everyone today.
		data := map[string]string{"link": n.link, "type": "retention"}
		if n.channelTitle != "" {
			data["channel_title"] = n.channelTitle
		}
		res, err := s.push.SendChannelPost(ctx, n.title, n.body, n.imageURL, data, n.tokens)
		if err != nil {
			s.log.Warn("retention: fcm send failed", "err", err, "tokens", len(n.tokens))
			continue
		}
		sent += res.Success
		failed += res.Failure
		if n.fresh {
			freshSent += res.Success
		}
		dead = append(dead, res.InvalidTokens...)
		for reason, n := range res.ErrCounts {
			reasons[reason] += n
		}
	}

	// Drop permanently-dead tokens so the next sweep doesn't pay for them again.
	// Best effort: a failed prune costs quota, not correctness.
	if len(dead) > 0 {
		if err := s.st.Q.DeleteDeviceTokens(ctx, dead); err != nil {
			s.log.Warn("retention: token prune failed", "err", err, "count", len(dead))
		} else {
			s.log.Info("retention: pruned dead device tokens", "count", len(dead))
		}
	}

	s.recordSend(ctx, sent, failed, freshSent, len(nudges))
	s.log.Info("retention sweep", "claimed", len(claimed), "devices", len(rows),
		"sent", sent, "fresh", freshSent, "failed", failed,
		"nudges", len(nudges), "pruned", len(dead), "reasons", reasons)
}

// recordSend writes ONE aggregate analytics row per sweep, never one per user.
//
// Per-user push events would add ~13k rows a day from this rail alone and bury
// the events table, and they would be redundant: retention_push_state.last_push_at
// already carries the per-user send time, which is what the open-rate query joins
// against. What is missing from the database is the fleet-level view — how many
// nudges actually went out, how many carried real content, and how the failure
// rate is trending — so that is what this records.
func (s *Scheduler) recordSend(ctx context.Context, sent, failed, fresh, groups int) {
	props, err := json.Marshal(map[string]any{
		"rail": "retention", "sent": sent, "failed": failed,
		"fresh": fresh, "groups": groups,
	})
	if err != nil {
		return
	}
	if err := s.st.Q.InsertEvent(ctx, db.InsertEventParams{
		Name: "push.sent", Source: "server", Props: props, UserID: nil,
	}); err != nil {
		s.log.Debug("retention: event write failed", "err", err)
	}
}
