-- +goose Up
-- +goose StatementBegin

CREATE TABLE clickup_accounts
(
    user_id           INTEGER      PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
    -- The personal API token (pk_...), sealed with the server's secret key
    -- (AES-256-GCM, nonce first). Never stored in the clear.
    clac_token_sealed BYTEA        NOT NULL,
    -- The ClickUp workspace ("team" in its API) timers run in.
    clac_team_id      BIGINT       NOT NULL
        CONSTRAINT clac_team_positive CHECK (clac_team_id > 0),
    -- The list new tasks are created in. NULL: not chosen yet.
    clac_list_id      VARCHAR(32),
    clac_list_name    VARCHAR(256),
    clac_created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    clac_updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);

COMMENT ON TABLE clickup_accounts IS 'Subset
A user''s ClickUp connection. Without a row the timer button stays hidden
for them.';

CREATE TRIGGER clickup_accounts_set_updated_at BEFORE UPDATE ON clickup_accounts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at('clac_updated_at');

CREATE TABLE clickup_source_tasks
(
    user_id         INTEGER      NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
    -- The source as the API names it: a channel id, a playlist id, or
    -- PICKS:<channel id>. Not a foreign key, since sources live in three
    -- tables; the row outlives untracking, so re-adding keeps the task.
    cust_source     VARCHAR(64)  NOT NULL,
    cust_task_id    VARCHAR(32)  NOT NULL,
    -- As ClickUp had them when the task was made, for showing.
    cust_task_name  VARCHAR(512) NOT NULL,
    cust_task_url   VARCHAR(512) NOT NULL,
    cust_created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    cust_updated_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, cust_source)
);

COMMENT ON TABLE clickup_source_tasks IS 'Data
The ClickUp task a user''s time on one source (playlist or channel) is
tracked against.';

CREATE TRIGGER clickup_source_tasks_set_updated_at BEFORE UPDATE ON clickup_source_tasks
    FOR EACH ROW EXECUTE FUNCTION set_updated_at('cust_updated_at');

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE clickup_source_tasks;
DROP TABLE clickup_accounts;
-- +goose StatementEnd
