-- +goose Up
-- +goose StatementBegin

-- A collection can be archived instead of deleted: out of the sidebar's
-- lists and the "add to collection" sheets, its videos and its ClickUp task
-- kept, back with one click.
ALTER TABLE collections
    ADD COLUMN coll_archived_at TIMESTAMPTZ;

COMMENT ON COLUMN collections.coll_archived_at IS
'When the user archived this collection; NULL while it is in use.';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE collections DROP COLUMN coll_archived_at;
-- +goose StatementEnd
