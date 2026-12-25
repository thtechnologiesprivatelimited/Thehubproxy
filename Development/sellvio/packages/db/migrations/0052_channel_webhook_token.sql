-- Per-channel webhook token, so a push-based marketplace can identify which
-- seller an order belongs to without trusting the request body.
ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS webhook_token text;

CREATE UNIQUE INDEX IF NOT EXISTS channels_webhook_token_unique
  ON channels (webhook_token);
