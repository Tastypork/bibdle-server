-- Server nicknames live on the membership. players.display_name stays the account
-- name (global display name, otherwise the username). players.username is the
-- account username used when there is no global display name.
-- live_embeds.created_at is when the current board message was posted. Edits do
-- not change it. A later post after 10 minutes replaces message_id and
-- created_at; the previous Discord message is left in place.
-- The last create/edit/fallback outcome is sanitized. Counts are attempts on
-- this row. No channel ids, message ids, guild ids, or tokens.

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS nickname text;

ALTER TABLE players ADD COLUMN IF NOT EXISTS username text;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS created_at timestamptz;

UPDATE live_embeds
SET created_at = now()
WHERE message_id IS NOT NULL AND created_at IS NULL;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS last_op text;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS last_http_status integer;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS last_discord_code integer;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS last_discord_message text;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS last_at timestamptz;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS ok_count integer NOT NULL DEFAULT 0;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS fail_count integer NOT NULL DEFAULT 0;

ALTER TABLE live_embeds DROP CONSTRAINT IF EXISTS live_embeds_last_op_check;

ALTER TABLE live_embeds
  ADD CONSTRAINT live_embeds_last_op_check
  CHECK (last_op IS NULL OR last_op IN ('create', 'edit', 'fallback'));

-- Players on the current board only. ordinal is the order they first became
-- active in this board's window. A new board replaces these rows.
CREATE TABLE IF NOT EXISTS live_board_players (
  guild_id text NOT NULL,
  channel_id text NOT NULL,
  day date NOT NULL,
  player_id uuid NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  PRIMARY KEY (guild_id, channel_id, day, player_id)
);
