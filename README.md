# bibdle-server

HTTP API and Discord interactions for Bibdle, a KJV-only daily Bible guessing game. Discord is the daily game (slash commands and an Activity). The web app is unlimited practice and stores nothing.

The API contract is [docs/api.md](docs/api.md) (v0.6). Game slugs are `classic`, `quote`, `emoji`, `verse`, and `scripture-or-shakespeare`.

## Stack

Netlify Functions and one scheduled function. Postgres is any standard database, including Neon, through `DATABASE_URL`. The SQL is plain Postgres. There is no Netlify Database provisioning. Schema migrations live in `db/migrations`. Deploy runs them with `pg`, then imports puzzles. The first request applies any migration that is still pending.

The runtime uses the URL as given. On Neon that is the pooled host (it contains `-pooler`) and `sslmode=require`, with a pool of at most 2 connections per function instance. Migrations open one direct connection. The direct host is the pooled host with `-pooler` removed, so there is no second secret. Any host other than `localhost` or `127.0.0.1` must set `sslmode` to `require`, `prefer`, `verify-ca`, or `verify-full`. Those modes verify the certificate with Node's default hostname check. `no-verify` is only for localhost. A remote URL with no `sslmode`, `sslmode=disable`, or an unknown mode does not connect: database routes return 503 `db_tls_required`, health reports `db_ok: false`, and the build skips migrations without logging the URL. Localhost and `127.0.0.1` without `sslmode` stay cleartext so local Postgres tests can connect. The URL is never logged.

`content/portraits.tar.age` is age ciphertext of a tar of WebP portraits. Import decrypts it in memory and stages the images into that deploy's Netlify Blobs. The blob key is an HMAC of the character id under a key derived from `BIBDLE_PUZZLE_KEY`. Plaintext is not committed. If that variable is unset, portrait import is skipped with the rest of the import. Finished Classic, Quote, and Emoji games then return `reveal.portrait_url`. The image routes check that the game is finished before they serve bytes.

The puzzle day is the America/Los_Angeles date at request time. The close-out function is scheduled at 07:00 and 08:00 UTC and returns before it opens a database connection unless that instant is midnight in Los Angeles. There is no hourly database job.

## Environment

Secrets come only from the environment. `.env` is gitignored. Copy `.env.example` and fill it locally. Do not commit values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | yes, for channel posts | Bot token for the live channel image, the daily summary, and share uploads. Interaction follow-ups use the interaction token. |
| `DISCORD_PUBLIC_KEY` | yes | Hex public key. Every interaction is signature-checked. |
| `DISCORD_CLIENT_SECRET` | yes, for Activity login | OAuth client secret. Scopes are `identify` and `guilds.members.read`. |
| `BIBDLE_PUZZLE_KEY` | yes, to import puzzles | age identity (`AGE-SECRET-KEY-1...`). Never committed. |
| `BIBDLE_SESSION_SECRET` | yes | HMAC key for Activity session tokens and practice tokens. |
| `DATABASE_URL` | yes, for any route that reads or writes | Pooled Postgres URL. On Neon, the host contains `-pooler` and the query includes `sslmode=require`. |
| `DISCORD_TEST_GUILD_ID` | optional | A guild that used to have guild-scoped commands. Registration clears that guild's copy so it does not shadow the global commands. Not committed. |
| `BIBDLE_SCHEDULE_MIN_DAYS` | no | Fail import when fewer than this many days are scheduled ahead. Default 0 for this short test batch. Under 120 days is always a warning. |
| `DISCORD_API_BASE` | no | Discord API origin. Default `https://discord.com/api/v10`. Tests point it at a fake server. |

The Discord application id is `1577068495051558932`. It is public and lives in code.

`GET /api/health` reports a boolean for each of `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_CLIENT_SECRET`, `BIBDLE_PUZZLE_KEY`, `BIBDLE_SESSION_SECRET`, `DISCORD_TEST_GUILD_ID`, and `DATABASE_URL`, plus `db_ok` and `content_imported` (the puzzle row count). It never returns a value, length, or prefix. `db_ok` is false when `DATABASE_URL` is unset, and other database routes then return 503 `db_not_configured`. An interaction with a missing or invalid signature is still 401. Calling health when the database is configured wakes it, so use it as a manual or one-off deploy check, not a frequent monitor.

## Content

`content/recipient.txt` is the public age recipient. The committed `content/*.gz.age` files, including `content/m2/`, are gzip, then age, and stay ciphertext. The importer decrypts with `BIBDLE_PUZZLE_KEY` and gunzips in memory. It never writes puzzle plaintext into the repository. `content/portraits.tar.age` is staged into the deploy blob store during that same import, as described above. It loads the root batch, then each later batch, and merges puzzles and schedules. If `DATABASE_URL` is unset, the build logs that it is skipping migrations and import, and the deploy succeeds. If `BIBDLE_PUZZLE_KEY` is unset, import logs that it is skipping and the deploy continues. `/api/health` reports each unset variable. `content_imported` stays null until a later import can be counted.

```bash
npm run encrypt -- --input /path/to/private/plaintext --out content
```

The plaintext directory holds `classic.json`, `quote.json`, `emoji.json`, `verse.json`, `scripture-or-shakespeare.json` (or `sss.json`), `schedule.json`, `census.json` (or `characters.census.json`), `kjv.json`, and `pg100.txt` (or `shakespeare.txt`). Those files stay out of this repo. The canonical KJV and Gutenberg #100 travel inside the ciphertext. The importer checks them byte for byte, checks each mode's schema, refuses a shared name or alias with no same-name label, and upserts in batches of 100.

`BIBDLE_SCHEDULE_MIN_DAYS` defaults to 0 for this milestone so the short test batch (2026-11-30 through 2027-01-03) can deploy. A horizon under 120 days is still a warning. The 30-day failure remains available by setting the variable.

Published puzzle numbers ignore `test_puzzle_number` in the schedule file. `DAY_ONE` in `src/time.ts` is `2026-12-09` (America/Los_Angeles), and that date is puzzle No. 1 in every mode. A later Los Angeles date is that many days plus 1, so 2026-12-10 is No. 2. Dates, puzzle order, and the midnight rollover stay on the schedule. Days before the anchor are 0 or negative and remain in the practice pool. Import writes the number from that anchor on every run, including after a database wipe. Games, live messages, summaries, and share text copy the stored number.

On deploy, migrations run before import. Each file is applied once, recorded in `schema_migrations`, and guarded by an advisory lock so overlapping deploys and cold starts are safe. The first request applies any migration that is still pending, then imports anything the build could not write yet. The game schema itself is unchanged.

## Local checks

```bash
createdb bibdle   # or any local Postgres
export DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:5432/bibdle
export BIBDLE_SESSION_SECRET=local-dev-secret
npm install
npm test
npm run build
```

`npm test` runs the unit, integration, and end-to-end tests against that Postgres. The end-to-end test signs fake Discord interactions and runs start, guesses, reveal, the result square, the per-server board, and the practice spoiler rule. `npm run build` typechecks, migrates when `DATABASE_URL` is set, and skips import when no key is present. With `DATABASE_URL` unset, the build skips both steps and still succeeds.

`npm run dev` serves the API on port 8787. `npm run register-commands` registers `/start`, `/scoreboard`, and `/leaderboard` globally, so they appear in every server that installs the app (Discord can take up to an hour to show new global commands). If `DISCORD_TEST_GUILD_ID` is set, it also clears that guild's old guild-scoped copy.

## Still needs the real Discord and Netlify setup

This repo does not deploy, publish the Discord app, or talk to a real server.

- Put the age recipient in `content/recipient.pub`, encrypt the real batch, and commit only the ciphertext.
- Set the env vars above on the Netlify site. `DATABASE_URL` is the Neon pooled connection string (`sslmode=require`). The site does not use Netlify Database.
- Run `npm run register-commands` against the dummy guild once the bot token and test guild id are set.
- Install the bot on that dummy server with permission integer `274877959168` (View Channel, Send Messages, Embed Links, Attach Files, and Send Messages in Threads). Read Message History is not part of that integer. See [docs/api.md](docs/api.md).
- Confirm a preview deploy's `/api/health` shows the booleans. With the database URL and puzzle key set, `db_ok` is true and `content_imported` is above zero. Without the URL, `DATABASE_URL` and `db_ok` are false and the preview still deploys.

## Notice

Game mechanics follow the Bibdle design, which credits the five games to proxim/bibdle. This repo does not copy that project's source or art. See `NOTICE`.
