-- Bibdle Milestone 1 schema. Plain Postgres only.
-- Netlify applies this file on deploy. Do not run it against a hosted database by hand.
-- games.points is the hidden score (0 through 6). No API response may select it for a client.

CREATE TABLE players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discord_user_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  avatar text,
  help_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guilds (
  guild_id text PRIMARY KEY,
  last_launch_channel_id text,
  previous_launch_channel_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  guild_id text NOT NULL REFERENCES guilds (guild_id),
  player_id uuid NOT NULL REFERENCES players (id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (guild_id, player_id)
);

CREATE INDEX memberships_player_key ON memberships (player_id);

-- Server-side traits for Classic feedback. The public guess list is a projection
-- of id, name, same_name_label, aliases, and testament.
CREATE TABLE characters (
  id text PRIMARY KEY,
  name text NOT NULL,
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
  same_name_label text,
  testament text,
  first_book text,
  roles jsonb,
  tribe_or_nation text,
  era text,
  gender text
);

CREATE TABLE puzzles (
  id text PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('classic', 'quote', 'emoji', 'verse', 'shakespeare')),
  day date,
  practice_seed boolean NOT NULL DEFAULT false,
  puzzle_number integer,
  locked_at timestamptz,
  payload jsonb NOT NULL,
  CHECK (NOT (practice_seed AND day IS NOT NULL))
);

-- Many practice-seed and unscheduled rows share a null day. A real day is unique per mode.
CREATE UNIQUE INDEX puzzles_mode_day_key ON puzzles (mode, day) WHERE day IS NOT NULL;
CREATE INDEX puzzles_practice_key ON puzzles (mode, practice_seed, day);

CREATE TABLE games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES players (id),
  mode text NOT NULL CHECK (mode IN ('classic', 'quote', 'emoji', 'verse', 'shakespeare')),
  day date NOT NULL,
  puzzle_id text NOT NULL REFERENCES puzzles (id),
  puzzle_number integer,
  status text NOT NULL CHECK (status IN ('open', 'solved', 'missed')),
  box text,
  points smallint NOT NULL DEFAULT 0,
  snapshot jsonb NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  closed_by_reset boolean NOT NULL DEFAULT false,
  UNIQUE (player_id, mode, day),
  CHECK (points BETWEEN 0 AND 6),
  CHECK (
    box IS NULL
    OR (mode = 'shakespeare' AND box IN ('green', 'yellow', 'red'))
    OR (mode <> 'shakespeare' AND box IN ('green', 'yellow', 'orange', 'red'))
  ),
  CHECK (
    (status = 'open' AND box IS NULL AND finished_at IS NULL)
    OR (status IN ('solved', 'missed') AND box IS NOT NULL AND finished_at IS NOT NULL)
  )
);

COMMENT ON COLUMN games.points IS 'Hidden points from 0 to 6. Computed on the server. Never return to a client.';
COMMENT ON TABLE games IS 'One result per player, mode, and Pacific puzzle day.';

CREATE INDEX games_player_day_key ON games (player_id, day);
CREATE INDEX games_day_status_key ON games (day, status);

CREATE TABLE guesses (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  index integer NOT NULL CHECK (index >= 0),
  guess text NOT NULL,
  feedback jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, index)
);

CREATE TABLE session_guilds (
  session_id text NOT NULL,
  guild_id text NOT NULL,
  player_id uuid NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, guild_id)
);

CREATE TABLE live_embeds (
  guild_id text NOT NULL REFERENCES guilds (guild_id),
  channel_id text NOT NULL,
  day date NOT NULL,
  message_id text NOT NULL,
  PRIMARY KEY (guild_id, channel_id, day)
);

CREATE TABLE summary_posts (
  guild_id text NOT NULL REFERENCES guilds (guild_id),
  day date NOT NULL,
  channel_id text,
  message_id text,
  status text NOT NULL CHECK (status IN ('posted', 'skipped')),
  posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, day)
);

CREATE TABLE content_imports (
  content_hash text PRIMARY KEY,
  imported_at timestamptz NOT NULL DEFAULT now()
);

-- Per-server results are the player's finished games joined through membership.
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
JOIN games g ON g.player_id = m.player_id
WHERE g.status IN ('solved', 'missed');
