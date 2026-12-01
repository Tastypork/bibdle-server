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

The importer decrypts with `BIBDLE_PUZZLE_KEY` and gunzips in memory. It does not write plaintext. If that variable is unset, import logs a line and skips so the deploy still succeeds. `GET /api/health` then reports the variable unset.

For this milestone the schedule check defaults `BIBDLE_SCHEDULE_MIN_DAYS` to 0, because the committed batch only runs from 2026-11-30 through 2027-01-03. A horizon under 120 days is still logged as a warning. Set the variable to 30 when a full schedule is encrypted.

Tests encrypt fake fixtures with a key generated at test time. They do not decrypt the committed files.
