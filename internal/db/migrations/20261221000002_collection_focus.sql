-- +goose Up
-- +goose StatementBegin

-- Focus is the one to-do list: a collection is either in it, like a pinned
-- source, or waiting in the backlog. That replaces "on hold", which only
-- made sense beside a box of collections in progress.
ALTER TABLE collections
    DROP COLUMN coll_on_hold_at,
    ADD COLUMN coll_pinned_at TIMESTAMPTZ;

COMMENT ON COLUMN collections.coll_pinned_at IS
'When the user put this collection in Focus; NULL while it waits in the backlog. Counts toward the same Focus limit as sources.';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE collections
    DROP COLUMN coll_pinned_at,
    ADD COLUMN coll_on_hold_at TIMESTAMPTZ;
-- +goose StatementEnd
