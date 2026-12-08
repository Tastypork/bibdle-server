-- One row per production deploy that attempted guild command registration.
-- The client secret and the access token are never stored.

CREATE TABLE command_registrations (
  deploy_id text PRIMARY KEY,
  guild_id text NOT NULL,
  names text[] NOT NULL,
  http_status integer NOT NULL,
  step text NOT NULL CHECK (step IN ('token', 'commands', 'entry_point')),
  entry_point_handler integer,
  complete boolean NOT NULL DEFAULT false,
  registered_at timestamptz NOT NULL DEFAULT now()
);
