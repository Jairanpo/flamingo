-- Time is tracked in ClickUp now (see create_clickup); Toggl goes away
-- with its settings. Down brings the tables back, empty.
-- +goose Up
-- +goose StatementBegin
DROP TABLE toggl_channel_rule_tags;
DROP TABLE toggl_channel_rules;
DROP TABLE tags;
DROP TABLE toggl_accounts;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

CREATE TABLE tags
(
    tag_id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id        INTEGER     NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
    -- Kept exactly as typed (Toggl tags are Title Case by habit);
    -- uniqueness ignores case.
    tag_name       VARCHAR(64) NOT NULL,
    tag_created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- lets toggl_channel_rule_tags require the tag to be the same user's
    CONSTRAINT tags_user_tag_unique UNIQUE (user_id, tag_id)
);

CREATE UNIQUE INDEX idx_tags_user_name ON tags (user_id, lower(tag_name));

COMMENT ON TABLE tags IS 'Data
A Toggl Track tag a user applies to time entries.';

CREATE TABLE toggl_channel_rules
(
    user_id           INTEGER      NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
    chan_id           VARCHAR(24)  NOT NULL REFERENCES channels (chan_id),
    -- What to call the time entry. NULL: the playlist's title, else the
    -- channel's name.
    tcru_entry_name VARCHAR(256),
    -- The Toggl project, by name. NULL: no project.
    tcru_project    VARCHAR(128),
    tcru_created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    tcru_updated_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, chan_id)
);

COMMENT ON TABLE toggl_channel_rules IS 'Data
How a channel''s videos are tracked in one user''s Toggl Track. The
playlist layer arrives with phase 7.';

CREATE TRIGGER toggl_channel_rules_set_updated_at BEFORE UPDATE ON toggl_channel_rules
    FOR EACH ROW EXECUTE FUNCTION set_updated_at('tcru_updated_at');

CREATE TABLE toggl_channel_rule_tags
(
    user_id INTEGER     NOT NULL,
    chan_id VARCHAR(24) NOT NULL,
    tag_id  INTEGER     NOT NULL,
    PRIMARY KEY (user_id, chan_id, tag_id),
    FOREIGN KEY (user_id, chan_id) REFERENCES toggl_channel_rules (user_id, chan_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, tag_id) REFERENCES tags (user_id, tag_id) ON DELETE CASCADE
);

COMMENT ON TABLE toggl_channel_rule_tags IS 'Linking
The tags a channel rule adds to every entry, besides the automatic
Youtube and Youtube:<Channel>.';

-- +goose StatementEnd


-- +goose StatementBegin

CREATE TABLE toggl_accounts
(
    user_id              INTEGER     PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
    -- The API token, sealed with the server's secret key (AES-256-GCM,
    -- nonce first). Never stored in the clear.
    toac_token_sealed    BYTEA       NOT NULL,
    -- The workspace to file entries under. NULL: the account's default.
    toac_workspace_id    BIGINT
        CONSTRAINT toac_workspace_positive CHECK (toac_workspace_id > 0),
    toac_created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    toac_updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE toggl_accounts IS 'Subset
A user''s Toggl Track connection. Without a row the timer button stays
hidden for them.';

CREATE TRIGGER toggl_accounts_set_updated_at BEFORE UPDATE ON toggl_accounts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at('toac_updated_at');

-- +goose StatementEnd

