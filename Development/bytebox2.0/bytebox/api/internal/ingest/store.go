package ingest

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SystemUserID is the fixed "ByteBox" account that owns every ingested video.
// Must match the row seeded in migration 0044_terabox_ingest.sql (and the
// duplicated constant in internal/video for the animated-preview gate).
var SystemUserID = uuid.MustParse("00000000-0000-0000-0000-0000000b0b00")

// Job mirrors a terabox_ingest_jobs row (the columns the pipeline touches).
type Job struct {
	ID         uuid.UUID
	Surl       string
	FsID       *string
	SourceURL  string
	Status     string
	FileID     *uuid.UUID
	ShareToken *string
	ErrorCode  *string
	TgChatID   *int64
	TgMsgID    *int64
	Attempts   int32
	UpdatedAt  time.Time
}

// Stale is whether the job has sat in a non-terminal state long enough that no
// worker can still be on it — the asynq task timeout is 60 minutes, so past that
// the row was orphaned (worker killed mid-download) and re-pasting the link
// should be able to restart it.
func (j Job) Stale() bool {
	switch j.Status {
	case "ready", "failed":
		return false
	}
	return time.Since(j.UpdatedAt) > 75*time.Minute
}

// Repo is a thin raw-pgx layer for the two ingest tables. Kept off sqlc so the
// feature needs no codegen step; every other table still goes through st.Q.
type Repo struct{ pool *pgxpool.Pool }

// NewRepo builds the ingest-jobs repository over the shared pgx pool.
func NewRepo(pool *pgxpool.Pool) *Repo { return &Repo{pool: pool} }

const jobCols = `id, surl, fs_id, source_url, status, file_id, share_token, error_code, tg_chat_id, tg_msg_id, attempts, updated_at`

func scanJob(row pgx.Row) (Job, error) {
	var j Job
	err := row.Scan(&j.ID, &j.Surl, &j.FsID, &j.SourceURL, &j.Status, &j.FileID,
		&j.ShareToken, &j.ErrorCode, &j.TgChatID, &j.TgMsgID, &j.Attempts, &j.UpdatedAt)
	return j, err
}

// CreateOrGet inserts a job for (surl, fs_id); if one already exists (duplicate
// paste) it returns the existing row with created=false. The unique index on
// (surl, COALESCE(fs_id,'')) makes this race-safe.
func (r *Repo) CreateOrGet(ctx context.Context, surl string, fsID *string, sourceURL string, chatID, msgID *int64) (Job, bool, error) {
	row := r.pool.QueryRow(ctx, `
		INSERT INTO terabox_ingest_jobs (surl, fs_id, source_url, tg_chat_id, tg_msg_id)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (surl, COALESCE(fs_id, '')) DO NOTHING
		RETURNING `+jobCols, surl, fsID, sourceURL, chatID, msgID)
	j, err := scanJob(row)
	if err == nil {
		return j, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Job{}, false, err
	}
	// Conflict: fetch the existing job.
	existing, err := r.GetBySurl(ctx, surl, fsID)
	return existing, false, err
}

func (r *Repo) Get(ctx context.Context, id uuid.UUID) (Job, error) {
	return scanJob(r.pool.QueryRow(ctx, `SELECT `+jobCols+` FROM terabox_ingest_jobs WHERE id = $1`, id))
}

func (r *Repo) GetBySurl(ctx context.Context, surl string, fsID *string) (Job, error) {
	key := ""
	if fsID != nil {
		key = *fsID
	}
	return scanJob(r.pool.QueryRow(ctx,
		`SELECT `+jobCols+` FROM terabox_ingest_jobs WHERE surl = $1 AND COALESCE(fs_id,'') = $2`, surl, key))
}

func (r *Repo) SetStatus(ctx context.Context, id uuid.UUID, status string) error {
	_, err := r.pool.Exec(ctx,
		`UPDATE terabox_ingest_jobs SET status = $2, attempts = attempts + 1, updated_at = now() WHERE id = $1`,
		id, status)
	return err
}

func (r *Repo) SetReady(ctx context.Context, id, fileID uuid.UUID, shareToken string) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE terabox_ingest_jobs
		SET status = 'ready', file_id = $2, share_token = $3, error_code = NULL, updated_at = now()
		WHERE id = $1`, id, fileID, shareToken)
	return err
}

func (r *Repo) SetFailed(ctx context.Context, id uuid.UUID, code string) error {
	_, err := r.pool.Exec(ctx,
		`UPDATE terabox_ingest_jobs SET status = 'failed', error_code = $2, updated_at = now() WHERE id = $1`,
		id, code)
	return err
}

// LookupDedup returns the blob + file already stored for a TeraBox source key.
func (r *Repo) LookupDedup(ctx context.Context, key string) (sha string, fileID uuid.UUID, ok bool, err error) {
	err = r.pool.QueryRow(ctx,
		`SELECT blob_sha256, file_id FROM terabox_ingest_dedup WHERE terabox_key = $1`, key).
		Scan(&sha, &fileID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", uuid.Nil, false, nil
	}
	if err != nil {
		return "", uuid.Nil, false, err
	}
	return sha, fileID, true, nil
}

func (r *Repo) PutDedup(ctx context.Context, key, sha string, fileID uuid.UUID) error {
	_, err := r.pool.Exec(ctx, `
		INSERT INTO terabox_ingest_dedup (terabox_key, blob_sha256, file_id)
		VALUES ($1, $2, $3) ON CONFLICT (terabox_key) DO NOTHING`, key, sha, fileID)
	return err
}

// ChannelHasPostForBlob reports whether the channel already has a post whose
// attached file shares this content hash — the idempotency guard so a re-ingested
// video is never posted twice. Keyed on blob_sha256 (content identity), NOT
// file_id: the source-dedup path mints a fresh files row for the same bytes, so a
// file_id check would never match and the guard would be dead.
func (r *Repo) ChannelHasPostForBlob(ctx context.Context, channelID uuid.UUID, blobSha string) (bool, error) {
	var exists bool
	err := r.pool.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM channel_posts cp
			JOIN files f ON f.id = cp.file_id
			WHERE cp.channel_id = $1 AND f.blob_sha256 = $2)`,
		channelID, blobSha).Scan(&exists)
	return exists, err
}
