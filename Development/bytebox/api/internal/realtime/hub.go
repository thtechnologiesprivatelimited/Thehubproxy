// Package realtime is ByteBox's WebSocket fan-out hub for chat + channels.
// Server→client delivery is decoupled across API instances via Valkey (Redis)
// pub/sub: a sender Publishes to rt:user:<uid>; every instance PSUBSCRIBEs
// rt:user:* and writes to whichever local connections belong to that user.
package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

const (
	userChannelPrefix = "rt:user:"
	onlineKeyPrefix   = "rt:online:"
	seenKeyPrefix     = "rt:seen:"
	// onlineTTL outlives 2 ping intervals so a brief write hiccup doesn't flap
	// a user offline; every ping refreshes it.
	onlineTTL = 75 * time.Second
)

type client struct {
	uid  uuid.UUID
	conn *websocket.Conn
	send chan []byte
}

// InboundHandler processes a raw client→server frame (e.g. typing). It is
// invoked off the read loop so a slow DB lookup can't stall the socket.
type InboundHandler func(ctx context.Context, uid uuid.UUID, raw []byte)

// Hub tracks local WebSocket connections per user and bridges them to Valkey
// pub/sub for cross-instance delivery.
type Hub struct {
	rdb       *redis.Client
	log       *slog.Logger
	mu        sync.RWMutex
	conns     map[uuid.UUID]map[*client]struct{}
	onInbound InboundHandler
}

// NewHub starts the pub/sub bridge and returns the hub. ctx governs the
// background subscriber's lifetime.
func NewHub(ctx context.Context, rdb *redis.Client, log *slog.Logger) *Hub {
	h := &Hub{rdb: rdb, log: log, conns: map[uuid.UUID]map[*client]struct{}{}}
	go h.subscribe(ctx)
	return h
}

// SetInboundHandler registers the callback for client→server frames. Wired once
// at startup by the API layer (which holds the store for typing fan-out).
func (h *Hub) SetInboundHandler(fn InboundHandler) { h.onInbound = fn }

// markOnline (re)asserts the user's presence key with a sliding TTL.
func (h *Hub) markOnline(ctx context.Context, uid uuid.UUID) {
	_ = h.rdb.Set(ctx, onlineKeyPrefix+uid.String(), "1", onlineTTL).Err()
}

// touchSeen records a last-seen timestamp (shown only while offline).
func (h *Hub) touchSeen(ctx context.Context, uid uuid.UUID) {
	_ = h.rdb.Set(ctx, seenKeyPrefix+uid.String(), strconv.FormatInt(time.Now().Unix(), 10), 0).Err()
}

// Online reports which of the given users currently have a live connection.
func (h *Hub) Online(ctx context.Context, uids []uuid.UUID) map[uuid.UUID]bool {
	out := make(map[uuid.UUID]bool, len(uids))
	if len(uids) == 0 {
		return out
	}
	pipe := h.rdb.Pipeline()
	cmds := make(map[uuid.UUID]*redis.IntCmd, len(uids))
	for _, u := range uids {
		cmds[u] = pipe.Exists(ctx, onlineKeyPrefix+u.String())
	}
	_, _ = pipe.Exec(ctx)
	for u, c := range cmds {
		out[u] = c.Val() > 0
	}
	return out
}

// LastSeen returns the user's last-seen unix seconds, or (0,false) if unknown.
func (h *Hub) LastSeen(ctx context.Context, uid uuid.UUID) (int64, bool) {
	v, err := h.rdb.Get(ctx, seenKeyPrefix+uid.String()).Result()
	if err != nil {
		return 0, false
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}

func (h *Hub) subscribe(ctx context.Context) {
	ps := h.rdb.PSubscribe(ctx, userChannelPrefix+"*")
	defer ps.Close()
	ch := ps.Channel()
	for {
		select {
		case <-ctx.Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			uid, err := uuid.Parse(strings.TrimPrefix(msg.Channel, userChannelPrefix))
			if err != nil {
				continue
			}
			h.deliverLocal(uid, []byte(msg.Payload))
		}
	}
}

func (h *Hub) deliverLocal(uid uuid.UUID, payload []byte) {
	h.mu.RLock()
	targets := make([]*client, 0, len(h.conns[uid]))
	for c := range h.conns[uid] {
		targets = append(targets, c)
	}
	h.mu.RUnlock()
	for _, c := range targets {
		select {
		case c.send <- payload:
		default: // slow consumer — drop rather than block the fan-out
		}
	}
}

// Publish delivers an event to one user across all instances.
func (h *Hub) Publish(ctx context.Context, uid uuid.UUID, event any) {
	b, err := json.Marshal(event)
	if err != nil {
		return
	}
	_ = h.rdb.Publish(ctx, userChannelPrefix+uid.String(), b).Err()
}

// PublishMany fans one event out to several users (chat members, channel subs).
func (h *Hub) PublishMany(ctx context.Context, uids []uuid.UUID, event any) {
	b, err := json.Marshal(event)
	if err != nil {
		return
	}
	for _, uid := range uids {
		_ = h.rdb.Publish(ctx, userChannelPrefix+uid.String(), b).Err()
	}
}

func (h *Hub) add(c *client) {
	h.mu.Lock()
	if h.conns[c.uid] == nil {
		h.conns[c.uid] = map[*client]struct{}{}
	}
	h.conns[c.uid][c] = struct{}{}
	h.mu.Unlock()
}

// remove drops a connection and reports whether the user has no local
// connections left (single-instance deploy ⇒ they are now fully offline).
func (h *Hub) remove(c *client) bool {
	h.mu.Lock()
	last := false
	if m := h.conns[c.uid]; m != nil {
		delete(m, c)
		if len(m) == 0 {
			delete(h.conns, c.uid)
			last = true
		}
	}
	h.mu.Unlock()
	return last
}

// goOffline clears the presence key and stamps last-seen the moment a user's
// final connection drops, so peers see them offline promptly (no TTL lag).
func (h *Hub) goOffline(ctx context.Context, uid uuid.UUID) {
	_ = h.rdb.Del(ctx, onlineKeyPrefix+uid.String()).Err()
	h.touchSeen(ctx, uid)
}

// Serve upgrades the request to a WebSocket for the authenticated user and keeps
// it open: a write pump drains the send channel; the read loop keeps the
// connection alive and detects close. Sends/creates happen over REST, which then
// Publishes here — so this surface is the live delivery feed.
func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, uid uuid.UUID) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	c := &client{uid: uid, conn: conn, send: make(chan []byte, 64)}
	h.add(c)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	// Presence: assert online now; on the last connection's exit, clear it and
	// stamp last-seen (use a detached context — r.Context() is already cancelled).
	h.markOnline(ctx, uid)
	defer func() {
		if h.remove(c) {
			h.goOffline(context.WithoutCancel(ctx), uid)
		}
	}()

	go h.writePump(ctx, c)

	hello, _ := json.Marshal(map[string]any{"type": "connected"})
	_ = c.conn.Write(ctx, websocket.MessageText, hello)

	for {
		_, data, err := c.conn.Read(ctx)
		if err != nil {
			cancel()
			c.conn.Close(websocket.StatusNormalClosure, "")
			return
		}
		// Client→server frames (currently: typing). Handled off the read loop
		// so a DB lookup can't stall delivery on this socket.
		if h.onInbound != nil && len(data) > 0 {
			go h.onInbound(ctx, uid, data)
		}
	}
}

func (h *Hub) writePump(ctx context.Context, c *client) {
	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case msg := <-c.send:
			wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.conn.Write(wctx, websocket.MessageText, msg)
			cancel()
			if err != nil {
				return
			}
		case <-ping.C:
			pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
			h.markOnline(ctx, c.uid) // sliding presence refresh
		}
	}
}
