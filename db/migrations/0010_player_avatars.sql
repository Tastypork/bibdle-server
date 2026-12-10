-- Guild avatar hash for this member (the server profile picture). Null when
-- the member has no guild avatar. The global avatar stays on players.avatar
-- as a CDN URL, or null. Both are refreshed from the interaction member
-- payload and from the guild member fetch on a web request.
-- The URL shown on a board is chosen with the display name: guild hash, then
-- global avatar, then Discord's default (computed when the image is drawn).

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS guild_avatar text;

-- The avatar URL chosen for this player on the current live board. It is the
-- same URL as the scoreboard and recap row. Null when the player has no guild
-- or global avatar. A new board replaces these rows.

ALTER TABLE live_board_players ADD COLUMN IF NOT EXISTS avatar text;
