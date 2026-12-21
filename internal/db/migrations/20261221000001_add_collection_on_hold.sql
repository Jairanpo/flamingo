-- +goose Up
-- +goose StatementBegin

-- A collection can wait in the backlog, like a source off Focus: out of
-- the "Collections" box until put back in progress. Only the box changes;
-- its videos, order and ClickUp task stay.
ALTER TABLE collections
    ADD COLUMN coll_on_hold_at TIMESTAMPTZ;

COMMENT ON COLUMN collections.coll_on_hold_at IS
'When the user put this collection on hold (it waits in the backlog); NULL while in progress.';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE collections DROP COLUMN coll_on_hold_at;
-- +goose StatementEnd
