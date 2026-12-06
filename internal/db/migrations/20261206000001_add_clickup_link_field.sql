-- +goose Up
-- +goose StatementBegin

-- The task custom field (a URL field) a source's YouTube link is written
-- to. Remembered from the last task set up, so the next sheet starts there.
-- NULL: links are not written to a field.
ALTER TABLE clickup_accounts
    ADD COLUMN clac_link_field_id   VARCHAR(64),
    ADD COLUMN clac_link_field_name VARCHAR(256);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE clickup_accounts
    DROP COLUMN clac_link_field_name,
    DROP COLUMN clac_link_field_id;
-- +goose StatementEnd
