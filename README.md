# bibdle-server

HTTP API and Discord interactions for Bibdle, a KJV-only daily Bible guessing game. Discord is the daily game (slash commands and an Activity). The web app is unlimited practice and stores nothing.

The API contract is [docs/api.md](docs/api.md) (v0.2). Game slugs are `classic`, `quote`, `emoji`, `verse`, and `scripture-or-shakespeare`.

## Stack

Netlify Functions and one scheduled function. Postgres through `@netlify/database` and `NETLIFY_DB_URL`. The SQL is plain Postgres. Schema migrations live in `netlify/database/migrations` and Netlify applies them on deploy.

The puzzle day is the America/Los_Angeles date at request time. The close-out function is scheduled at 07:00 and 08:00 UTC and returns before it opens a database connection unless that instant is midnight in Los Angeles. There is no hourly database job. The free plan wakes the database only for requests and that one midnight run.

## Environment

Secrets come only from the environment. `.env` is gitignored. Copy `.env.example` and fill it locally. Do not commit values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | yes, for channel posts | Bot token for embeds, the daily summary, and share uploads. Interaction follow-ups use the interaction token. |
| `DISCORD_PUBLIC_KEY` | yes | Hex public key. Every interaction is signature-checked. |
| `DISCORD_CLIENT_SECRET` | yes, for Activity login | OAuth client secret. Scopes are `identify` and `guilds.members.read`. |
| `BIBDLE_PUZZLE_KEY` | yes, to import puzzles | age identity (`AGE-SECRET-KEY-1...`). Never committed. |
| `BIBDLE_SESSION_SECRET` | yes | HMAC key for Activity session tokens and practice tokens. |
| `NETLIFY_DB_URL` | injected by Netlify | Postgres connection string. Local tests point this at a local database. |
| `DISCORD_TEST_GUILD_ID` | register script only | Guild id for `npm run register-commands`. Not committed. |
| `BIBDLE_SCHEDULE_MIN_DAYS` | no | Fail import when fewer than this many days are scheduled ahead. Default 0 for this short test batch. Under 120 days is always a warning. |
| `DISCORD_API_BASE` | no | Discord API origin. Default `https://discord.com/api/v10`. Tests point it at a fake server. |

The Discord application id is `1577068495051558932`. It is public and lives in code.

`GET /api/health` reports a boolean for each of `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_CLIENT_SECRET`, `BIBDLE_PUZZLE_KEY`, `BIBDLE_SESSION_SECRET`, `DISCORD_TEST_GUILD_ID`, and `NETLIFY_DB_URL`, plus `db_ok` and `content_imported` (the puzzle row count). It never returns a value, length, or prefix. Calling it wakes the database, so use it as a manual or one-off deploy check, not a frequent monitor.

## Content

`content/recipient.txt` is the public age recipient. The committed `content/*.gz.age` files are gzip, then age, and stay ciphertext. The importer decrypts with `BIBDLE_PUZZLE_KEY` and gunzips in memory. It never writes plaintext. If `BIBDLE_PUZZLE_KEY` is unset, import logs that it is skipping and the deploy continues. `/api/health` reports the variable unset and `content_imported` stays 0 until a later import.

```bash
npm run encrypt -- --input /path/to/private/plaintext --out content
```

The plaintext directory holds `classic.json`, `quote.json`, `emoji.json`, `verse.json`, `scripture-or-shakespeare.json` (or `sss.json`), `schedule.json`, `census.json` (or `characters.census.json`), `kjv.json`, and `pg100.txt` (or `shakespeare.txt`). Those files stay out of this repo. The canonical KJV and Gutenberg #100 travel inside the ciphertext. The importer checks them byte for byte, checks each mode's schema, refuses a shared name or alias with no same-name label, and upserts in batches of 100.

`BIBDLE_SCHEDULE_MIN_DAYS` defaults to 0 for this milestone so the short test batch (2026-11-30 through 2027-01-03) can deploy. A horizon under 120 days is still a warning. The 30-day failure remains available by setting the variable.

On Netlify, migrations run after the build command. The build upserts when the tables already exist and the key is set. The first request after a new schema imports anything the build could not write yet.

## Local checks

```bash
createdb bibdle   # or any local Postgres
export NETLIFY_DB_URL=postgres://USER:PASSWORD@127.0.0.1:5432/bibdle
export BIBDLE_SESSION_SECRET=local-dev-secret
npm install
npm test
npm run build
```

`npm test` runs the unit, integration, and end-to-end tests against that Postgres. The end-to-end test signs fake Discord interactions and runs start, guesses, reveal, the result square, the per-server board, and the practice spoiler rule. `npm run build` typechecks and skips import when no key and no ciphertext are present.

`npm run dev` serves the API on port 8787. `npm run register-commands` registers `/start`, `/scoreboard`, and `/leaderboard` on `DISCORD_TEST_GUILD_ID` only.

## Still needs the real Discord and Netlify setup

This repo does not deploy, publish the Discord app, or talk to a real server.

- Put the age recipient in `content/recipient.pub`, encrypt the real batch, and commit only the ciphertext.
- Set the env vars above on the Netlify site. Netlify injects `NETLIFY_DB_URL` after the database is enabled.
- The site must be on a credit-based Netlify plan so Netlify Database exists.
- Run `npm run register-commands` against the dummy guild once the bot token and test guild id are set.
- Install the bot on that dummy server with Send Messages, Attach Files, and Embed Links.
- Confirm a preview deploy's `/api/health` shows the booleans, `db_ok: true`, and a `content_imported` count above zero.

## Notice

Game mechanics follow the Bibdle design, which credits the five games to proxim/bibdle. This repo does not copy that project's source or art. See `NOTICE`.
