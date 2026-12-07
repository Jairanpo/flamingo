-- +goose Up
-- +goose StatementBegin

-- A playlist made in Flamingo from a list of video links: a course that
-- only exists on its maker's own site, its videos unlisted on YouTube. It
-- lives with YouTube's playlists so everything else (labels, pins, sorting,
-- ClickUp tasks) treats it the same. Its id starts with FM, which YouTube
-- never uses; a sync reads its videos one by one instead of asking YouTube
-- for a playlist that is not there.
ALTER TABLE playlists
    ADD COLUMN play_made_by  INTEGER REFERENCES users (user_id) ON DELETE CASCADE,
    ADD COLUMN play_site_url VARCHAR(512);

COMMENT ON COLUMN playlists.play_made_by IS
'The user who made this playlist in Flamingo; NULL for one from YouTube.';
COMMENT ON COLUMN playlists.play_site_url IS
'Where a Flamingo-made playlist lives on its maker''s site, if given.';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM user_playlists
 WHERE play_id IN (SELECT play_id FROM playlists WHERE play_made_by IS NOT NULL);
DELETE FROM playlists WHERE play_made_by IS NOT NULL;
ALTER TABLE playlists
    DROP COLUMN play_site_url,
    DROP COLUMN play_made_by;
-- +goose StatementEnd
