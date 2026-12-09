-- Each server keeps its own games, streaks, and boards. An empty guild_id is the
-- player's direct-message space, which is separate from every server.
-- Existing games have no server, so all player data is cleared.

TRUNCATE guesses, games, session_guilds, memberships, players, live_embeds, summary_posts, guilds;

DROP VIEW IF EXISTS server_day_results;

ALTER TABLE games ADD COLUMN guild_id text NOT NULL DEFAULT '';
ALTER TABLE games DROP CONSTRAINT games_player_id_mode_day_key;
ALTER TABLE games ADD CONSTRAINT games_player_guild_mode_day_key UNIQUE (player_id, guild_id, mode, day);

DROP INDEX IF EXISTS games_player_day_key;
CREATE INDEX games_player_guild_day_key ON games (player_id, guild_id, day);
CREATE INDEX games_guild_day_key ON games (guild_id, day);

CREATE VIEW server_day_results AS
SELECT
  m.guild_id,
  m.player_id,
  m.joined_at,
  m.active,
  g.id AS game_id,
  g.mode,
  g.day,
  g.status,
  g.box,
  g.points,
  g.puzzle_number,
  g.closed_by_reset
FROM memberships m
JOIN games g ON g.player_id = m.player_id AND g.guild_id = m.guild_id
WHERE g.status IN ('solved', 'missed');
