# Puzzle ciphertext

`recipient.txt` is the public age recipient. The matching private key is `BIBDLE_PUZZLE_KEY` and is never committed.

Each other file is gzip-compressed JSON or text, then age-encrypted to that recipient. The names are:

- `classic.json.gz.age`
- `quote.json.gz.age`
- `emoji.json.gz.age`
- `verse.json.gz.age`
- `scripture-or-shakespeare.json.gz.age`
- `schedule.json.gz.age`
- `census.json.gz.age`
- `kjv.json.gz.age`
- `pg100.txt.gz.age`
- `trivia.classic.json.gz.age`

`trivia.classic.json.gz.age` is gzip, then age, like the puzzle files. Import reads it in memory and keeps only the one recorded Classic line on each puzzle. The line list, refs, and puzzle-to-line choices are not stored and are not sent to the client. A puzzle with no recorded line omits `prompt.trivia`.

The importer decrypts with `BIBDLE_PUZZLE_KEY` and gunzips in memory. It does not write puzzle plaintext into the repository. If that variable is unset, import logs a line and skips so the deploy still succeeds. `GET /api/health` then reports the variable unset.

`portraits.tar.age` is age ciphertext of a tar of WebP files, not gzip JSON. Import decrypts it in memory. During the build it stages each image under `.netlify/blobs/deploy` for that deploy's blob store. The blob key is an HMAC-SHA256 of the character id, using a key derived from `BIBDLE_PUZZLE_KEY`. The same step is skipped when that variable is unset. Tests use a generated image, not this file.

`content/` is the first batch. `content/m2/` is the next batch and holds the six game files only (`classic`, `quote`, `emoji`, `verse`, `scripture-or-shakespeare`, and `schedule`). The importer loads the root batch, then `m2`, and merges puzzles and schedules. A repeated puzzle id, a repeated date for one game, or a schedule row whose puzzle id is missing fails the import. Importing the same batches again updates rows in place. `pg100.txt.gz.age` in the root is the full Project Gutenberg eBook 100 and is shared by every batch.

For this milestone the schedule check defaults `BIBDLE_SCHEDULE_MIN_DAYS` to 0, because the committed batches run from 2026-11-30 through 2027-02-07. A horizon under 120 days is still logged as a warning. Set the variable to 30 when a full schedule is encrypted.

Tests encrypt fake fixtures with a key generated at test time. They do not decrypt the committed files.
