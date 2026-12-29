# Bibdle API contract v0.6

The Activity and the web practice app call this API on the same origin. bibdle-web proxies `/api/*` to bibdle-server. Responses are JSON unless a route says otherwise.

Points are never returned. Answers and references are returned only in `reveal`, and only once that game is finished. Classic letter masks and Quote hints are returned only at the guesses the rules unlock. `portrait_url` is inside that reveal, and only when the finished answer has a portrait.

## Errors

`{ "error": { "code", "message" } }` with an HTTP status.

| Code | When |
| --- | --- |
| `unauthorized` | Missing or bad session, or the Discord code exchange failed. |
| `not_member` | `guild_id` is not a server this session belongs to. |
| `no_guild` | A server-only action was called without `guild_id`. Share does this. Scoreboard and leaderboard do too. |
| `game_finished` | The game is already over. |
| `bad_index` | The guess index is not the next free slot, or it repeats a slot with a different guess. |
| `invalid_guess` | The guess is not a guess-list id, was already used, or the body is malformed. |
| `not_finished` | A portrait was requested before that game was solved or out of guesses. |
| `not_found` | Unknown game, missing puzzle, unknown guess-list hash, or a finished game with no portrait. |
| `rate_limited` | Too many guesses in a short window. |
| `db_not_configured` | `DATABASE_URL` is unset. Database routes return 503. `/api/health` still returns 200. An unsigned `POST /api/interactions` is still 401. |
| `db_tls_required` | `DATABASE_URL` points at a remote host without verified TLS (`sslmode` missing, `disable`, `no-verify`, or unknown). Database routes return 503. `/api/health` still returns 200 with `db_ok: false`. |

Times are ISO 8601 UTC. `date_pt` is the America/Los_Angeles date, `YYYY-MM-DD`.

## Game slugs

`classic`, `quote`, `emoji`, `verse`, `scripture-or-shakespeare`.

That last slug is the only name for Scripture or Shakespeare. Path parameters, the `game` field, and the keys of `day.games` all use it.

## Auth

`POST /api/auth/discord` with `{ "code" }`.

```json
{
  "access_token": "discord-access-token",
  "session_token": "signed-session",
  "expires_at": "2026-12-08T00:00:00.000Z",
  "user": { "id": "discord-user-id", "global_name": "Ada", "avatar_url": null }
}
```

The client runs the Embedded App SDK `authorize` with scopes `identify` and `guilds.members.read`, then sends `Authorization: Bearer <session_token>` on later calls. `guild_id` and `channel_id` are optional query or body fields.

Games, streaks, shares, and portraits belong to one server: playing in one server does not finish, count, or show the game in another. With no `guild_id` (a DM launch), the game is stored in the player's separate direct-message space, with its own streaks. It does not create a server scoreboard row, a leaderboard row, or a channel post. `POST /api/share` without `guild_id` returns `no_guild`.

## Day

`GET /api/day?guild_id&channel_id`

```json
{
  "puzzle_number": 12,
  "date_pt": "2026-12-01",
  "next_reset_at": "2026-12-02T08:00:00.000Z",
  "help_seen_at": null,
  "streak": { "daily": { "current": 3, "best": 6 } },
  "games": {
    "classic": { "status": "finished", "guesses_used": 3, "box": "yellow", "available": true },
    "quote": { "status": "not_started", "available": true },
    "emoji": { "status": "in_progress", "guesses_used": 1, "available": true },
    "verse": { "status": "not_started", "available": true },
    "scripture-or-shakespeare": { "status": "not_started", "available": false }
  }
}
```

`status` is `not_started`, `in_progress`, or `finished`. `box` is present only when finished: `green`, `yellow`, `orange`, or `red`. Classic, Quote, and Verse use the guess the puzzle was solved on: 1 or 2 is `green`, 3 or 4 is `yellow`, 5 or 6 is `orange`, and a miss is `red`. Emoji is pass/fail: any solve within the six guesses is `green`, a miss is `red`, and a game that was not played stays `gray`. Emoji never uses `yellow` or `orange`. Scripture or Shakespeare uses how many of the three rounds were right: 3 is `green`, 2 is `yellow`, 1 is `orange`, and 0 is `red`. `available` is false when that mode has no puzzle today.

`streak.daily` is this player's run of consecutive days with any finished game, the same numbers as `streak.daily` on a finished game. Both are 0 for a player who has not finished a game. Today does not break a streak that is still open.

`POST /api/help-seen` returns `{ "help_seen_at" }`. The first call sets it. Later calls return the same timestamp.

## Prompt

`prompt` is one of:

| type | Used by | Fields |
| --- | --- | --- |
| `classic` | Classic | `text` is always `Name the character`. `trivia` is the one line chosen for this puzzle. The field is omitted when the puzzle has no line. |
| `text` | Quote, Verse | `text` |
| `emoji` | Emoji | `emoji`: the strings revealed so far |
| `passage` | Scripture or Shakespeare | `text`, `round` (1-based), `total` (3) |

Practice guess responses include the updated `prompt` and `box` (`null` until the practice game ends). `prompt.trivia` is that same one line, or it is omitted.

## Hints

`hints_unlocked` is an array of `{ "id", "value" }`. A hint is absent until the rule unlocks it. A correct guess does not unlock a later hint.

Classic uses one object, id `letters`. `value` is the display name with each unrevealed letter replaced by `_`. Spaces and punctuation stay where they are. The last letter is always `_`.

| When | What `value` gains |
| --- | --- |
| Guess 1 was wrong | the first eligible letter |
| Guess 3 was wrong | the next eligible letter |
| Guess 4 was wrong | the next eligible letter |

If fewer than three letters are eligible, a later unlock leaves `value` unchanged.

Quote, in this order:

| id | When | `value` |
| --- | --- | --- |
| `first_letter` | Guess 1 was wrong | the speaker's first letter |
| `book` | Guess 3 was wrong | the book |
| `chapter` | Guess 4 was wrong | the chapter, as a string |

Emoji and Verse hints are unchanged.

## Feedback

Each entry is `{ "index", "guess", "feedback" }`. `guess` is the guess-list id, or `scripture` / `shakespeare` for a round. Indexes start at 0. Resending the same index and the same guess returns the current game. A different guess at a used index is `bad_index`.

Classic:

```json
{
  "type": "classic",
  "traits": {
    "testament": { "value": "Old", "color": "green" },
    "book": { "value": "Exodus", "color": "yellow" },
    "role": { "value": "Prophet", "color": "gray" },
    "people": { "value": "Not stated", "color": "gray", "not_stated": true },
    "era": { "value": "Exodus and wilderness", "color": "yellow", "arrow": "up" },
    "gender": { "value": "Male", "color": "green" }
  }
}
```

Trait order is testament, book, role, people, era, gender. `color` is `green`, `yellow`, or `gray`. Era is yellow when the guess is one step away in the nine-era order. `arrow` is `up` when the answer is earlier and `down` when it is later, on every wrong era. A trait the text does not settle is gray with `not_stated: true` and value `Not stated`.

Verse. White means the same Testament and a different section. Yellow means the same section and a different book. Gray means a different Testament. Green means the right book. The arrow is on every wrong book.

```json
{ "type": "verse", "book": "Exodus", "color": "yellow", "arrow": "up" }
```

Quote and emoji: `{ "type": "quote", "correct": false }` or `{ "type": "emoji", "correct": true }`.

Scripture or Shakespeare: `{ "type": "scripture-or-shakespeare", "correct": true, "source": "scripture" }`. `source` is `scripture` or `shakespeare`.

## Reveal

`reveal` is present only when the game is finished. `portrait_url` is set only then, and only for a Classic, Quote, or Emoji answer that has a portrait. Otherwise the field is left out. Before the game is finished, no portrait field appears anywhere in the JSON.

```json
{
  "answer": "Zedek Fixture",
  "reference": "Genesis 1:1",
  "description": "A one-line description.",
  "character_id": "zedek-1",
  "emoji": [{ "emoji": "🌲", "meaning": "a tree" }],
  "rounds": [{ "text": "...", "source": "scripture", "attribution": "Genesis 1:1", "correct": true }],
  "portrait_url": "/api/game/classic/portrait"
}
```

`answer` is the character's display name, the book, or the round sources. For Classic and Quote that is the name the player was identifying, including a display name that differs from the census id. `reference` is the KJV reference, the event reference, or the round attributions. `description` and `character_id` are set for character reveals. `emoji` is set for Emoji. `rounds` is set for Scripture or Shakespeare. `portrait_url` is `/api/game/<game>/portrait` for a daily game. For practice it is `/api/practice/<game>/portrait?practice_id=<grant>`. The grant is not the `practice_id` from `/next`. Omitted fields are left out.

## Portraits

`GET /api/game/:game/portrait` needs the same session as the other daily game routes. `GET /api/practice/:game/portrait?practice_id=<grant>` does not. The server checks that this player's daily game, or the practice grant, is finished (solved or out of guesses) before it reads the image.

The image response is `Content-Type: image/webp` and `Cache-Control: private, no-store`. An unfinished game is 403 `not_finished` with the usual JSON error and no image bytes. A finished game with no portrait is 404 `not_found`, also with no image bytes. Verse and Scripture or Shakespeare have no portrait. There is no public blob URL.

## Streak

On a finished game:

```json
{
  "streak": {
    "game": { "current": 3, "best": 5 },
    "solve": { "current": 1, "best": 4 },
    "perfect": { "current": 0, "best": 2 },
    "daily": { "current": 3, "best": 6 }
  }
}
```

`game` is consecutive days that mode was finished. `solve` is consecutive days it was solved (for Scripture or Shakespeare, all three rounds answered). `perfect` is consecutive days with a green box: a solve in 1 or 2 guesses, any Emoji solve, or all 3 Scripture or Shakespeare rounds right. `daily` is consecutive days with any finished game. Today does not break a streak that is still open.

## Daily game

`GET /api/game/:game?guild_id&channel_id`

`POST /api/game/:game/guess` with `{ "index", "guess_id" | "answer", "guild_id"?, "channel_id"? }`. Scripture or Shakespeare sends `answer`.

Both return:

```json
{
  "game": "classic",
  "puzzle_number": 12,
  "status": "in_progress",
  "prompt": { "type": "classic", "text": "Name the character", "trivia": "One line about the answer." },
  "hints_unlocked": [],
  "entries": [],
  "max_guesses": 6,
  "guesses_used": 1
}
```

Finished games add `outcome` (`solved` or `missed`), `result` (`3/6`, `X/6`, `2/3`, or for Emoji `✓` on a solve and `✗` on a miss), `box` (the same `green` / `yellow` / `orange` / `red` values as `games.*.box` on `GET /api/day`), `reveal`, and `streak`. `closed_by_reset` is true when midnight closed the game. An Emoji game still in progress has no `result`; the client shows guesses used out of 6, such as `2/6`. Finished Emoji `result` is never `N/6` or `X/6`.

Guess caps are 6, except Scripture or Shakespeare which has 3 rounds. Guesses are guess-list ids, never free text.

## Guess lists

`GET /api/guess-list` returns `{ "characters": { "hash", "url" }, "books": { "hash", "url" } }` with `Cache-Control: public, max-age=60`.

`GET /api/guess-list/:hash` returns the list with `Cache-Control: public, max-age=31536000, immutable`.

Character entries: `{ "id", "name", "aliases", "testament" }`. There are 123. `name` is the display name and is unique: `joseph` is `Joseph`, `joseph-of-nazareth` is `Joseph the Carpenter`, and `joseph-of-arimathea` is `Joseph of Arimathea`. `same_name_label` is not sent. `aliases` stay on the entry for matching records and are not shown. The list has no traits, prominence, or answer flags. God and the Holy Ghost are not on it. Book entries: `{ "id", "name", "aliases", "testament", "section", "chapters", "order" }`.

## Practice

No auth and nothing is stored.

`POST /api/practice/:game/next` with `{ "seen_ids": [] }` (max 500) returns `{ "practice_id", "prompt", "max_guesses" }`.

The puzzle's daily date is strictly before today's Los Angeles date, or the puzzle is a `practice_seed`. Today's, future, and unscheduled puzzles are never served.

`POST /api/practice/:game/guess` with `{ "practice_id", "entries", "guess" }` replays every entry, then applies `guess`. The response includes `entries`, `hints_unlocked`, `status`, `prompt`, `box` (`null` until the end, then the same `green` / `yellow` / `orange` / `red` values as a daily game), `max_guesses`, and `reveal` only when the practice game has ended. That reveal includes `portrait_url` when the answer has a portrait. Use that URL as given. The `practice_id` from `/next` is not accepted by the portrait route.

## Share

`POST /api/share` is multipart. Fields: `guild_id`, `channel_id`, `channel_type` (Discord channel type), `game` (`classic` or the other slugs, or `day`), and `image` (PNG, max 4 MB).

`channel_type` `1` (DM) or `3` (group DM) returns `{ "share": "client" }`. The bot does not post. There is no user install; Bibdle is a server install, and a DM has no bot post. Without `guild_id` and without one of those channel types, the status is 400 and the code is `no_guild`.

In a server channel or thread, the bot posts the card image and the spoiler-free share text in that channel, under the app's name, with a line crediting the player. The response is `{ "share": "bot", "message_id" }`. The text has no answer, guess, prompt, or points. If Discord returns 50001 or 50013, the bot does not retry and the response is `{ "share": "client" }`. A thread is its own channel: the post goes to the thread id the client sends.

## Boards

`GET /api/scoreboard?guild_id&day=today|yesterday`

`GET /api/leaderboard?guild_id&period=today|week|month|all`

Both require `guild_id`. Rows have `rank`, `player` (`discord_user_id`, `display_name`, `avatar`), `boxes` (five colors in Classic, Quote, Emoji, Verse, Scripture or Shakespeare order; each is `green`, `yellow`, `orange`, `red`, or `gray` when unfinished, using the same scale as `box`. Emoji is only `green`, `red`, or `gray`), `in_progress`, and `streak`. Discord scoreboard, leaderboard, and midnight recap text show the Emoji slot as `✅` when solved, `❌` when missed, and `⬛` when not played. The live board and recap PNG draw a green check or a red X on that slot. `avatar` is the guild avatar URL when this member has a server picture, otherwise the global avatar URL, otherwise null. The live board and the midnight recap use that same URL, then the other custom avatar, then Discord's default, then a plain placeholder if the fetch fails. Week rows also have `days_played` and `days_in_period`. Points are not included. Order is the hidden point total, then green boxes, then games played, then the daily streak. Tied rows share a rank.

## Health

`GET /api/health`

```json
{
  "env": {
    "DISCORD_BOT_TOKEN": true,
    "DISCORD_PUBLIC_KEY": true,
    "DISCORD_CLIENT_SECRET": false,
    "BIBDLE_PUZZLE_KEY": false,
    "BIBDLE_SESSION_SECRET": true,
    "DISCORD_TEST_GUILD_ID": false,
    "DATABASE_URL": true
  },
  "db_ok": true,
  "content_imported": 210,
  "content_import": {
    "content_hash": "hex sha256 of the ciphertext tree",
    "imported_at": "2026-12-07T23:00:00.000Z"
  },
  "content_files": {
    "content/quote.json.gz.age": "hex sha256 of that file's ciphertext bytes",
    "content/m2/quote.json.gz.age": "hex sha256 of that file's ciphertext bytes"
  },
  "commands": {
    "names": ["start", "scoreboard", "leaderboard"],
    "http_status": 200,
    "deploy_id": "the production deploy id",
    "at": "2026-12-08T00:00:00.000Z",
    "step": "commands",
    "error_detail": null
  },
  "entry_point_handler": 1,
  "commands_skip": null,
  "channel_posts": {
    "live_embeds_today": 1,
    "live_ok": 2,
    "live_failed": 0,
    "last_live": {
      "op": "edit",
      "http_status": 200,
      "code": null,
      "message": null,
      "at": "2026-12-09T23:00:00.000Z"
    },
    "recap_posted": 0,
    "recap_skipped": 0
  }
}
```

Each env entry is only a boolean: whether that variable is set. Values, lengths, and prefixes are not returned. `DATABASE_URL` is false when that variable is unset, and `db_ok` is then false without opening a connection. When the variable is set, `db_ok` is true only if `SELECT 1` succeeds. A remote URL without verified TLS leaves `db_ok` false and does not open a connection. `content_imported` is the number of puzzle rows, or `null` when that count cannot be read (including when the database is not configured). A number above zero means an import has landed.

`content_import` is the newest `content_imports` row (`imported_at`, then `content_hash`), or `null` when that row cannot be read. `content_hash` is the hex SHA-256 of the ciphertext tree, not of decrypted puzzles. The importer walks `content/` first, then each `content/<batch>/` directory that contains every game ciphertext file, in directory-name order. In each directory it takes `*.gz.age` files in name order and updates the hash with the path relative to `content/` (`quote.json.gz.age`, `m2/quote.json.gz.age`) and then the raw file bytes. A new import is skipped when that hash is already stored, so a deploy that does not change ciphertext keeps the existing row.

`content_files` maps each repo-relative `content/**/*.age` file this deploy reads (puzzle batches and `portraits.tar.age` when present) to the hex SHA-256 of those ciphertext bytes. It does not include decrypted bytes, payloads, or anything derived from `BIBDLE_PUZZLE_KEY`.

`commands` is the newest production command registration, or `null` when none is stored. `step` is `token` when the client-credentials request failed, `commands` when the global command PUT ran, and `entry_point` when that PUT succeeded but the entry-point handler was not confirmed. `http_status` is that step's status: a token `401` means the client secret was rejected, a commands `403` means the app is missing `applications.commands` and needs reinstalling, and a commands `400` means Discord rejected the global command payload. The global PUT sends the slash commands and exactly one entry-point command (`type` 4, `handler` 1). `entry_point_handler` is the handler value Discord returned for that command. `1` is `APP_HANDLER`. It is `null` when Discord did not return a handler. The row is finished when that PUT returns 2xx with handler `1`, or when a follow-up entry-point write returns 2xx. Until then, a later request retries at most once every five minutes.

`commands.error_detail` is `null` when that attempt kept no Discord error body. After a non-2xx response it is Discord's JSON `code`, `message`, and `errors` only. `code` is the numeric error code or `null`. `message` is Discord's message or `null`. `errors` is the field-path object of nested `code` and `message` values, or `null`. Request headers, the Authorization header, tokens, and environment values are not included. Messages are clipped, and the whole object is clipped to 2000 characters. These fields do not include the client secret or the access token.

`commands_skip` is why this request did not try to register: `not_production` when the Netlify deploy context is not `production`, `no_deploy_id` when that context is production but the deploy id is missing, and `missing_config` when `DISCORD_CLIENT_SECRET` is unset. It is `null` when registration may run. The field never includes secret values. The gate is `context.deploy.context` and `context.deploy.id` on the Netlify Functions handler ([Functions API reference](https://docs.netlify.com/build/functions/api/)). Deploy previews and branch deploys do not register commands. After a failed attempt, the function instance remembers that deploy id and, until five minutes have passed, later requests return without opening a direct database connection or taking the command advisory lock.

`channel_posts` has no channel ids, message ids, guild ids, or tokens. `live_embeds_today` is how many live rows for today's Pacific date have a message id. `live_ok` and `live_failed` count create, edit, and fallback attempts stored on those rows. `last_live` is the newest of those attempts today: `op` (`create`, `edit`, or `fallback`), `http_status`, Discord `code` or null, the sanitized Discord `message` or null, and `at`. The message has tokens, the Authorization header, and snowflake ids removed. `recap_posted` / `recap_skipped` count summary rows. When the database cannot be read, each count is `null` and `last_live` is `null`.

Database routes other than health fail closed with 503 `db_not_configured` when `DATABASE_URL` is unset. Do not poll health on a timer. A configured database should wake only for real requests and the midnight close-out.

## Discord

`POST /api/interactions` verifies the request signature before it touches the database. A missing or invalid signature is plain text `invalid request signature` with status 401. A valid ping is `{ "type": 1 }`. `/start` and the primary entry-point command answer `{ "type": 12 }` (`LAUNCH_ACTIVITY`) before any channel post. The Play button (`custom_id` `bibdle_play`) answers `{ "type": 12 }` the same way, before the database is opened. `/scoreboard` and `/leaderboard` are deferred (`type` 5) and finished with a webhook follow-up. If `DATABASE_URL` is unset, a verified command returns 503 `db_not_configured` instead of deferring. The Play button still answers `{ "type": 12 }`.

The bot posts with `DISCORD_BOT_TOKEN` under the app's name. There is no separate launch message. On a server channel's first launch of the Pacific day, from `/start` or the entry point, the bot posts one live message in that channel. A thread is its own launch channel: the message is keyed by guild, thread id, and Pacific date (`live_embeds.day`), and `puzzle_number` is stored on that row. A later launch the same day edits that message. A launch after midnight creates a new row and does not edit yesterday's message. If the edit returns HTTP 404 or Discord code 10008, the bot posts a new message and stores the new id. Edits run on a player's first guess of a game and when that game finishes. A burst on one function instance is debounced into one edit. Across instances, the `live_embeds` row holds a short lease (`lease_until`), so one instance publishes at a time. An instance that finds the lease held sets `dirty` and returns, and the holder publishes once more before it lets go, so two instances cannot both post a first message and the last image matches the latest board. The holder checks its lease again right before it sends. A lease that is never released runs out after 45 seconds. `message_id` is null on that row until the first post succeeds.

The current board is edited when activity is sent less than 10 minutes after that message was posted (`live_embeds.created_at`, unchanged by edits). The board lists only players who launched, opened `/api/day` or `/api/game`, or guessed in that channel during that window, in the order they first became active, and each row is that player's five boxes for the day. At 10 minutes or later the next activity posts a new message listing only the players in that send, and that message becomes current. Someone who has already finished all five games and opens Bibdle again does not post, edit, or get added. The previous message stays in the channel and is not edited again. A deleted message (HTTP 404 or Discord code 10008) is posted again immediately. Midnight Pacific still starts a new day's row, and the nightly close-out summary still includes every player who finished a game in that server that day. The clock is the time the update is sent, including after debounce. Two instances share the row's lease, so they cannot both post that fresh board. The live message is content plus one PNG attachment, not an embed. One listed player: `[name] is playing`. Two or more: the names, with `and` before the last, then `are playing`. A player is listed once they finish their first game of the day, in panel order (today's rank). The PNG has a small title, `Bibdle No.` and the puzzle number. Under that, one panel per listed player: a round avatar above that player's five boxes, in the order Classic, Quote, Emoji, Verse, Scripture or Shakespeare. A badge over the avatar's lower right shows a flame and that player's daily streak, the same number as `streak` on the scoreboard. There is no badge for a streak of 0. Panels sit in rows of up to 4 and wrap. Gray means not played. A game in progress may show a small marker on its gray box. If nobody has finished a game yet, the text is `No finished games yet.` and the image is the title with no panels. The PNG never includes answers, guess names, prompt text, or points. The bot posts it as `files[0]` (`bibdle.png`, attachment id 0). Each later edit is multipart and replaces that attachment. If rendering the PNG fails, or the edit fails for any reason other than a deleted message, the previous image stays and the bot does not post a second live message. If a stored avatar cannot be fetched, the bot uses Discord's default avatar and still posts. The message has one button, label `Play now!`, `custom_id` `bibdle_play`. A DM or group DM gets no live image and no other bot post.

The daily recap is posted by the close-out, shortly after 00:00 Pacific, in the guild's most recently launched channel or thread (`guilds.last_launch_channel_id`). If that post returns 50001, 50013, 404, or code 10003, it tries `previous_launch_channel_id` once. If that fails too, the day is recorded as skipped. A guild with nobody finished is skipped and nothing is posted. `summary_posts` is claimed before the post, so the 07:00 and 08:00 UTC runs and a retry cannot post the recap twice. The recap text is unchanged: yesterday's puzzle number and date, the server streak, one line per player in yesterday's rank order, yesterday's answers, and the same `Play now!` button. It also attaches a PNG of those players, titled `Bibdle No.` and yesterday's puzzle number, in the same order as the text, with each player's streak badge as of that day. The image does not show answers. If that PNG cannot be rendered, the recap is not posted and the claim is released so a later run can retry. Points are not.

When a launch has an interaction token and the bot post returns 50001 or 50013, the handler sends one interaction follow-up and does not retry the channel post. Share uses `{ "share": "client" }` instead, because that request has no interaction token. Discord 429 responses wait for `Retry-After` or `retry_after` (seconds), with at most three attempts and a five-second cap on one wait. Every bot message, edit, upload `payload_json`, and interaction message (`type` 4 or 7, plus webhook follow-ups) sets `allowed_mentions` to `{ "parse": [] }`, replacing any caller value. Mentions in the text still render, and nobody is notified, including a display name that contains `<@&role>`, `@everyone`, or `@here`. Logs from these calls are the status code, the Discord error code, and whether a message id was present. They do not include the bot token, the interaction token, the Authorization header, the request, the response, or the error body.

## Bot permissions

The install integer for this flow is `274877959168`. That is the 52224 base plus Send Messages in Threads:

| Permission | Bit | Value |
| --- | --- | --- |
| View Channel | `1 << 10` | 1024 |
| Send Messages | `1 << 11` | 2048 |
| Embed Links | `1 << 14` | 16384 |
| Attach Files | `1 << 15` | 32768 |
| Send Messages in Threads | `1 << 38` | 274877906944 |

52224 is the first four. Read Message History (`1 << 16`, 65536) is not included. [Get Channel Message](https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx) requires View Channel and Read Message History. This flow does not call it. [Edit Message](https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx) edits `content`, `embeds`, `flags`, and `components` when the bot is the author, by message id. [Create Message](https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx) requires Send Messages in a guild channel. The same page says a reply requires Read Message History. These posts are not replies. Buttons are `components` on that create. Embed Links is the permission whose description is that links are auto-embedded ([Permissions](https://github.com/discord/discord-api-docs/blob/main/developers/topics/permissions.mdx)). Attach Files is required for the result-card upload. In a thread, Send Messages is not inherited; Send Messages in Threads is required ([Threads](https://github.com/discord/discord-api-docs/blob/main/developers/topics/threads.mdx)). 52224 alone is enough for a normal text channel. It is not enough for a thread. `274877959168` covers both.

A design note named `274877958368`. That integer is Send Messages, Embed Links, Attach Files, Send Messages in Threads, Manage Server, Add Reactions, and View Audit Log. It does not include View Channel. Denying View Channel implicitly denies the other channel permissions ([Permissions](https://github.com/discord/discord-api-docs/blob/main/developers/topics/permissions.mdx)). The install integer above keeps View Channel.
