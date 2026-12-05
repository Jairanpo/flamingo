-- +goose Up
-- +goose StatementBegin

-- Shuffle: a new order every time you open the view, so a long playlist
-- shows something other than its top. The page sends a seed with each
-- visit; the order is a hash of the video id with it, so paging and the
-- page's background refreshes keep one order until you open it again.
INSERT INTO sort_orders (sort_code) VALUES ('SHUFFLE');

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
UPDATE users SET sort_code = 'DEFAULT' WHERE sort_code = 'SHUFFLE';
UPDATE user_channels SET sort_code = NULL WHERE sort_code = 'SHUFFLE';
UPDATE user_playlists SET sort_code = NULL WHERE sort_code = 'SHUFFLE';
UPDATE user_picks SET sort_code = NULL WHERE sort_code = 'SHUFFLE';
UPDATE collections SET sort_code = NULL WHERE sort_code = 'SHUFFLE';
DELETE FROM sort_orders WHERE sort_code = 'SHUFFLE';
-- +goose StatementEnd
