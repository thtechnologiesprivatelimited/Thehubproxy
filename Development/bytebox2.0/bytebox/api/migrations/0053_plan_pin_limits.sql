-- +goose Up
-- +goose StatementBegin

-- Pinned-chat caps (BUG_046): Free 5, Premium 10.
--
-- These live in plans.features rather than in Go because the ticket's own risk
-- note is that changing the number after release means a new build. features is
-- already read by /me and handed to the app, so the cap is one UPDATE here and
-- both halves — the server check and the number the app shows — follow.
--
-- jsonb_set-style merge (||) so the existing feature keys survive.
UPDATE plans SET features = features || '{"max_pinned_chats": 5}'  WHERE id = 'free';
UPDATE plans SET features = features || '{"max_pinned_chats": 10}' WHERE id = 'premium';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

UPDATE plans SET features = features - 'max_pinned_chats';

-- +goose StatementEnd
