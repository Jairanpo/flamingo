-- +goose Up
-- +goose StatementBegin

-- Latest listened: when this person last played the video (any progress
-- saved, or marked watched). Starring or hiding does not count, which is
-- why usvi_updated_at will not do. Mainly for music playlists: what you
-- had on lately comes first.
ALTER TABLE user_videos ADD COLUMN usvi_played_at TIMESTAMPTZ;  -- Data
UPDATE user_videos
   SET usvi_played_at = COALESCE(usvi_watched_at, usvi_updated_at)
 WHERE usvi_watched OR usvi_progress_seconds > 0;

INSERT INTO sort_orders (sort_code) VALUES ('PLAYED');

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
UPDATE users SET sort_code = 'DEFAULT' WHERE sort_code = 'PLAYED';
UPDATE user_channels SET sort_code = NULL WHERE sort_code = 'PLAYED';
UPDATE user_playlists SET sort_code = NULL WHERE sort_code = 'PLAYED';
UPDATE user_picks SET sort_code = NULL WHERE sort_code = 'PLAYED';
UPDATE collections SET sort_code = NULL WHERE sort_code = 'PLAYED';
DELETE FROM sort_orders WHERE sort_code = 'PLAYED';
ALTER TABLE user_videos DROP COLUMN usvi_played_at;
-- +goose StatementEnd
