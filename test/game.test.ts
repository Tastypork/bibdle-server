import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql } from "../src/db.ts";
import { eligibleIds } from "../src/game/practice.ts";
import { practiceToken, readToken } from "../src/auth/tokens.ts";
import { classicTiles } from "../src/game/feedback.ts";
import { addDays } from "../src/time.ts";
import { ANSWER_ID, ANSWER_NAME, OUT_OF_POOL, loadCorpus } from "./corpus.ts";
import { handleRequest } from "../src/api/router.ts";
import { api, assertNoHidden, signIn, useDatabase } from "./harness.ts";

useDatabase();

describe("daily game", () => {
  it("checks guesses on the server and hides points, the answer, and the first letter", async () => {
    const { today } = await loadCorpus();
    const { token } = await signIn();
    const early = await api("GET", "/api/game/classic", { token, guild: "111" });
    assert.equal(early.status, 200);
    assert.equal(early.text.includes(ANSWER_NAME), false);
    assert.equal(early.text.includes("FAKE-DESCRIPTION-SENTINEL"), false);
    assert.equal(early.text.includes("FAKE-EVENT-SUMMARY-SENTINEL"), false);
    assertNoHidden(early.json);

    const free = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: ANSWER_NAME },
    });
    assert.equal(free.status, 400);
    assert.equal(free.json?.error && (free.json.error as { code: string }).code, "invalid_guess");

    const first = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "nilo-1" },
    });
    assert.equal(first.status, 200);
    const traits = (first.json?.entries as Array<{ feedback: { traits: Record<string, { color: string; arrow?: string; not_stated?: boolean }> } }>)[0].feedback.traits;
    assert.equal(traits.era?.color, "yellow");
    assert.equal(traits.era?.arrow, "up");
    assert.equal(traits.people?.color, "yellow");
    assert.equal((first.json?.prompt as { type: string }).type, "none");
    assert.equal(first.text.includes(ANSWER_NAME), false);
    assert.deepEqual((first.json?.hints_unlocked as unknown[]), []);

    const again = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "nilo-1" },
    });
    assert.equal(again.status, 200);
    const clash = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "pim-1" },
    });
    assert.equal(clash.status, 409);
    const stored = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM guesses");
    assert.equal(Number(stored?.count), 1);

    for (const [index, guessId] of [
      [1, "pim-1"],
      [2, "heb-1"],
      [3, "quo-1"],
    ] as const) {
      const response = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        body: { index, guess_id: guessId },
      });
      assert.equal(response.status, 200, response.text);
    }
    const hinted = await api("GET", "/api/game/classic", { token, guild: "111" });
    assert.deepEqual(hinted.json?.hints_unlocked, [{ id: "first_letter", value: "Z" }]);
    assert.equal(hinted.text.includes(ANSWER_NAME), false);
    const quo = (hinted.json?.entries as Array<{ guess: string; feedback: { traits: Record<string, { not_stated?: boolean }> } }>).find(
      (entry) => entry.guess === "quo-1",
    );
    assert.equal(quo?.feedback.traits.role?.not_stated, true);
    const heb = (hinted.json?.entries as Array<{ guess: string; feedback: { traits: Record<string, { color: string }> } }>).find(
      (entry) => entry.guess === "heb-1",
    );
    assert.equal(heb?.feedback.traits.people?.color, "gray");
    assert.equal(hinted.text.includes("\"correct\""), false);

    const solved = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 4, guess_id: ANSWER_ID },
    });
    assert.equal(solved.status, 200);
    assert.equal((solved.json?.reveal as { answer?: string; portrait_url?: string })?.answer, ANSWER_NAME);
    assert.equal((solved.json?.reveal as { portrait_url?: string }).portrait_url, undefined);
    assert.equal((solved.json?.game), "classic");
    assert.deepEqual((solved.json?.streak as { daily: { current: number } }).daily.current, 1);
    assert.equal(solved.json?.box, "orange");
    assertNoHidden(solved.json);
    const points = await sql().one<{ points: number }>("SELECT points FROM games WHERE mode = 'classic'");
    assert.equal(points?.points, 2);
    const passage = await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token,
      guild: "111",
      body: { index: 0, answer: "scripture" },
    });
    assert.equal(passage.status, 200, passage.text);
    assert.equal((passage.json?.prompt as { type: string }).type, "passage");
    assert.equal((passage.json?.entries as Array<{ feedback: { type: string; source?: string } }>)[0].feedback.type, "scripture-or-shakespeare");
    const book = await api("POST", "/api/game/verse/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "Genesis" },
    });
    assert.equal(book.status, 400);
    const form = new FormData();
    form.set("game", "classic");
    form.set("image", new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }), "card.png");
    const unshared = await handleRequest(new Request("http://bibdle.test/api/share", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    }));
    assert.equal(unshared.status, 400);
    assert.equal(((await unshared.json()) as { error: { code: string } }).error.code, "no_guild");
    const day = await api("GET", "/api/day", { token, guild: "111" });
    const games = day.json?.games as { classic: { box?: string }; "scripture-or-shakespeare": { status: string } };
    assert.equal(games.classic.box, "orange");
    assert.equal(games["scripture-or-shakespeare"].status, "in_progress");
    assert.equal(day.json?.date_pt, today);
    assertNoHidden(day.json);
  });

  it("sets help_seen_at once", async () => {
    await loadCorpus();
    const { token, player } = await signIn();
    await sql().all(`UPDATE players SET help_seen_at = '2020-01-01T00:00:00Z' WHERE id = $1`, [player.id]);
    const seen = await api("POST", "/api/help-seen", { token });
    assert.equal(seen.json?.help_seen_at, "2020-01-01T00:00:00.000Z");
  });
});

describe("practice spoiler rule", () => {
  it("serves only past dailies and seeds, and reveals only at the end", async () => {
    const { today } = await loadCorpus();
    const eligible = await eligibleIds("classic", today);
    const rows = await sql().all<{ id: string; day: string | null; practice_seed: boolean }>(
      `SELECT id, day::text AS day, practice_seed FROM puzzles WHERE mode = 'classic'`,
    );
    const eligibleIdsSet = new Set(eligible.map((row) => row.id));
    for (const row of rows) {
      const allowed = row.practice_seed || (row.day !== null && row.day < today);
      assert.equal(eligibleIdsSet.has(row.id), allowed, row.id);
    }
    assert.equal(eligible.some((row) => row.id === `classic-${today}`), false);
    assert.equal(eligible.some((row) => row.id === `classic-${addDays(today, 1)}`), false);
    assert.equal(eligible.some((row) => row.id === "pool-classic"), false);
    assert.equal(eligible.some((row) => row.id === "seed-classic"), true);

    const seen = new Set<string>();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const response = await api("POST", "/api/practice/classic/next", { body: { seen_ids: [] } });
      assert.equal(response.status, 200);
      assert.equal(response.text.includes(ANSWER_NAME), false);
      assert.equal(response.text.includes("FAKE-DESCRIPTION-SENTINEL"), false);
      const claims = readToken(String(response.json?.practice_id), "practice");
      assert.ok(claims);
      assert.equal(eligibleIdsSet.has(claims.puzzleId), true);
      seen.add(claims.puzzleId);
    }
    const next = await api("POST", "/api/practice/classic/next", { body: { seen_ids: [] } });
    const practiceId = String(next.json?.practice_id);
    const wrong = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceId, entries: [], guess: "quo-1" },
    });
    assert.equal(wrong.status, 200);
    assert.equal(wrong.json?.reveal, undefined);
    assert.equal((wrong.json?.prompt as { type: string }).type, "none");
    assert.equal(wrong.json?.box, null);
    assert.equal(wrong.text.includes(ANSWER_NAME), false);
    const claims = readToken(practiceId, "practice");
    const puzzle = await sql().one<{ payload: { characterId?: string } }>("SELECT payload FROM puzzles WHERE id = $1", [
      claims?.puzzleId,
    ]);
    const right = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceId, entries: [{ guess_id: "quo-1" }], guess: puzzle?.payload.characterId },
    });
    assert.equal(right.status, 200);
    assert.ok(right.json?.reveal);
    const games = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM games");
    assert.equal(Number(games?.count), 0);
  });
});

describe("boards", () => {
  it("ranks by hidden points without returning them", async () => {
    await loadCorpus();
    const ada = await signIn("user-1", "Ada Player");
    const boa = await signIn("user-2", "Boa Player");
    await api("POST", "/api/game/classic/guess", { token: ada.token, guild: "111", body: { index: 0, guess_id: ANSWER_ID } });
    await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token: boa.token,
      guild: "111",
      body: { index: 0, answer: "shakespeare" },
    });
    await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token: boa.token,
      guild: "111",
      body: { index: 1, answer: "shakespeare" },
    });
    await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token: boa.token,
      guild: "111",
      body: { index: 2, answer: "scripture" },
    });
    const board = await api("GET", "/api/leaderboard?period=today", { token: ada.token, guild: "111" });
    assert.equal(board.status, 200);
    assertNoHidden(board.json);
    const rows = board.json?.rows as Array<{ player: { display_name: string } }>;
    assert.equal(rows[0].player.display_name, "Ada Player");
    assert.equal(rows[1].player.display_name, "Boa Player");
    const score = await api("GET", "/api/scoreboard", { token: ada.token, guild: "111" });
    assert.equal((score.json?.rows as unknown[]).length, 2);
    assertNoHidden(score.json);
  });
});

describe("guess list delivery", () => {
  it("serves a content hash with a long cache", async () => {
    await loadCorpus();
    const manifest = await api("GET", "/api/guess-list");
    assert.equal(manifest.headers.get("cache-control"), "public, max-age=60");
    const characters = manifest.json?.characters as { hash: string; url: string };
    const file = await api("GET", characters.url);
    assert.equal(file.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const entries = file.json as unknown as Array<Record<string, unknown>>;
    assert.ok(entries.some((entry) => entry.id === "god"));
    assert.ok(entries.some((entry) => entry.id === "dinah"));
    assert.ok(entries.some((entry) => entry.id === ANSWER_ID));
    const allowed = new Set(["id", "name", "same_name_label", "aliases", "testament"]);
    for (const entry of entries) {
      for (const key of Object.keys(entry)) assert.ok(allowed.has(key), key);
      assert.equal("prominence" in entry, false);
      assert.equal("practice_seed" in entry, false);
      assert.equal("traits" in entry, false);
      assert.equal("roles" in entry, false);
      assert.equal("tribe_or_nation" in entry, false);
      assert.equal("era" in entry, false);
      assert.equal("first_book" in entry, false);
    }
    assert.equal(file.text.includes("tribe_or_nation"), false);
    assert.equal(file.text.includes("Patriarchs"), false);
    assert.equal(file.text.includes("Hebrew"), false);
    const dinah = entries.find((entry) => entry.id === "dinah");
    assert.deepEqual(Object.keys(dinah ?? {}).sort(), ["aliases", "id", "name", "testament"]);
  });
});

type ClassicTile = { value?: string; color?: string; arrow?: string; not_stated?: boolean };

function classicFeedback(json: Record<string, unknown> | undefined): Record<string, ClassicTile> {
  const entries = json?.entries as Array<{ feedback: { traits?: Record<string, ClassicTile> } }> | undefined;
  return entries?.[0]?.feedback.traits ?? {};
}

describe("out-of-pool Classic traits", () => {
  const abnerAnswer = {
    testament: "Old",
    firstBook: "1 Samuel",
    roles: ["Warrior"],
    tribe: "Benjamin",
    era: "United kingdom",
    gender: "Male",
  };

  it("gives Dinah her own tiles in practice and in the daily game", async () => {
    await loadCorpus({ classicToday: "abner-1" });
    const practice = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceToken("classic", "seed-abner"), entries: [], guess: "dinah" },
    });
    assert.equal(practice.status, 200, practice.text);
    assert.equal(practice.text.includes("Abner Fixture"), false);
    assert.equal(practice.text.includes("FAKE-DESCRIPTION-SENTINEL"), false);
    assert.equal(practice.json?.reveal, undefined);
    const practiced = classicFeedback(practice.json);
    assert.equal(practiced.testament?.color, "green");
    assert.equal(practiced.testament?.value, "Old");
    assert.equal(practiced.book?.color, "gray");
    assert.equal(practiced.book?.value, "Genesis");
    assert.equal(practiced.role?.color, "gray");
    assert.equal(practiced.role?.value, "Other");
    assert.equal(practiced.role?.not_stated, undefined);
    assert.equal(practiced.people?.color, "gray");
    assert.equal(practiced.people?.value, "Hebrew");
    assert.equal(practiced.people?.not_stated, undefined);
    assert.equal(practiced.era?.color, "gray");
    assert.equal(practiced.era?.arrow, "down");
    assert.equal(practiced.era?.value, "Patriarchs");
    assert.equal(practiced.era?.not_stated, undefined);
    assert.equal(practiced.gender?.color, "gray");
    assert.equal(practiced.gender?.value, "Female");

    for (const person of OUT_OF_POOL) {
      const response = await api("POST", "/api/practice/classic/guess", {
        body: { practice_id: practiceToken("classic", "seed-abner"), entries: [], guess: person.id },
      });
      assert.equal(response.status, 200, response.text);
      const tiles = classicFeedback(response.json);
      assert.equal(tiles.role?.not_stated, undefined, person.id);
      assert.equal(tiles.people?.not_stated, undefined, person.id);
      assert.equal(tiles.era?.not_stated, undefined, person.id);
      assert.equal(tiles.role?.value, person.roles[0], person.id);
      assert.equal(tiles.people?.value, person.tribe, person.id);
      assert.equal(tiles.era?.value, person.era, person.id);
      assert.equal(response.text.includes("Abner Fixture"), false);
    }

    const { token } = await signIn("user-out-of-pool");
    const daily = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "dinah" },
    });
    assert.equal(daily.status, 200, daily.text);
    assert.equal(daily.text.includes("Abner Fixture"), false);
    assert.equal(daily.json?.reveal, undefined);
    const dailyTiles = classicFeedback(daily.json);
    assert.equal(dailyTiles.role?.value, "Other");
    assert.equal(dailyTiles.role?.color, "gray");
    assert.equal(dailyTiles.role?.not_stated, undefined);
    assert.equal(dailyTiles.people?.value, "Hebrew");
    assert.equal(dailyTiles.people?.color, "gray");
    assert.equal(dailyTiles.people?.not_stated, undefined);
    assert.equal(dailyTiles.era?.value, "Patriarchs");
    assert.equal(dailyTiles.era?.color, "gray");
    assert.equal(dailyTiles.era?.arrow, "down");
    assert.equal(dailyTiles.era?.not_stated, undefined);
    assert.equal(dailyTiles.testament?.color, "green");
    assert.equal(dailyTiles.book?.color, "gray");
    assert.equal(dailyTiles.book?.value, "Genesis");
    assert.equal(dailyTiles.gender?.color, "gray");
    assert.equal(dailyTiles.gender?.value, "Female");

    const rows = await sql().all<{
      id: string;
      testament: string | null;
      first_book: string | null;
      roles: string[] | null;
      tribe_or_nation: string | null;
      era: string | null;
      gender: string | null;
    }>(`SELECT id, testament, first_book, roles, tribe_or_nation, era, gender FROM characters`);
    let gaps = 0;
    for (const row of rows) {
      const tiles = classicTiles(
        abnerAnswer,
        {
          id: row.id,
          testament: row.testament,
          firstBook: row.first_book,
          roles: row.roles,
          tribe: row.tribe_or_nation,
          era: row.era,
          gender: row.gender,
        },
        false,
      );
      const role = tiles.find((tile) => tile.trait === "role");
      const people = tiles.find((tile) => tile.trait === "people");
      const era = tiles.find((tile) => tile.trait === "era");
      if (row.roles && row.roles.length > 0 && role?.not_stated) gaps += 1;
      if (row.tribe_or_nation && people?.not_stated) gaps += 1;
      if (row.era && era?.not_stated) gaps += 1;
    }
    assert.equal(gaps, 0);

    const quote = await api("POST", "/api/practice/quote/guess", {
      body: { practice_id: practiceToken("quote", "seed-quote"), entries: [], guess: "dinah" },
    });
    assert.equal(quote.status, 200, quote.text);
    assert.equal((quote.json?.entries as Array<{ feedback: { type: string; correct: boolean } }>)[0].feedback.type, "quote");
    assert.equal((quote.json?.entries as Array<{ feedback: { correct: boolean } }>)[0].feedback.correct, false);
    assert.equal(quote.text.includes("traits"), false);
    assert.equal(quote.text.includes(ANSWER_NAME), false);
    const emoji = await api("POST", "/api/practice/emoji/guess", {
      body: { practice_id: practiceToken("emoji", "seed-emoji"), entries: [], guess: "dinah" },
    });
    assert.equal(emoji.status, 200, emoji.text);
    assert.equal((emoji.json?.entries as Array<{ feedback: { type: string; correct: boolean } }>)[0].feedback.type, "emoji");
    assert.equal((emoji.json?.entries as Array<{ feedback: { correct: boolean } }>)[0].feedback.correct, false);
    assert.equal(emoji.text.includes(ANSWER_NAME), false);
  });
});
