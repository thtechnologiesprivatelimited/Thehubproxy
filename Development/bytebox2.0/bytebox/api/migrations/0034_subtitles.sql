-- +goose Up
-- +goose StatementBegin
-- User-uploaded caption track (.srt/.vtt) for a video, stored in object storage
-- under subtitles/<file_id>. Rendered by the in-app player's CC toggle.
ALTER TABLE files ADD COLUMN subtitle_key TEXT;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE files DROP COLUMN subtitle_key;
-- +goose StatementEnd
