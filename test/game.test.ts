import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql } from "../src/db.ts";
import { eligibleIds } from "../src/game/practice.ts";
import { readToken } from "../src/auth/tokens.ts";
import { addDays } from "../src/time.ts";
import { ANSWER_ID, ANSWER_NAME, ANSWER_TRIVIA, SEED_TRIVIA, loadCorpus } from "./corpus.ts";
import { handleRequest } from "../src/api/router.ts";
import { api, assertNoHidden, signIn, useDatabase } from "./harness.ts";

useDatabase();

describe("daily game", () => {
  it("checks guesses on the server and hides points, the answer, and the first letter", async () => {
    const { today } = await loadCorpus();
    const { token } = await signIn();
    const early = await api("GET", "/api/game/classic", { token, guild: "111" });
    assert.equal(early.status, 200);
    assert.equal((early.json?.prompt as { type?: string; text?: string; trivia?: string }).type, "classic");
    assert.equal((early.json?.prompt as { text?: string }).text, "Name the character");
    assert.equal((early.json?.prompt as { trivia?: string }).trivia, ANSWER_TRIVIA);
    assert.deepEqual(early.json?.hints_unlocked, []);
    assert.equal(early.text.includes(ANSWER_NAME), false);
    assert.equal(early.text.includes("displayName"), false);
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
    assert.equal((first.json?.prompt as { type: string; trivia?: string }).type, "classic");
    assert.equal((first.json?.prompt as { trivia?: string }).trivia, ANSWER_TRIVIA);
    assert.equal(first.text.includes(ANSWER_NAME), false);
    assert.equal(first.text.includes("Fixture"), false);
    assert.deepEqual(first.json?.hints_unlocked, []);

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
    assert.deepEqual(hinted.json?.hints_unlocked, [{ id: "letters", value: "Z" }]);
    assert.equal(hinted.text.includes(ANSWER_NAME), false);
    assert.equal(hinted.text.includes("Fixture"), false);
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
    assert.deepEqual(day.json?.streak, { daily: { current: 1, best: 1 } });
    assertNoHidden(day.json);
    const fresh = await signIn("user-fresh", "Fresh Player");
    const empty = await api("GET", "/api/day", { token: fresh.token, guild: "111" });
    assert.deepEqual(empty.json?.streak, { daily: { current: 0, best: 0 } });
  });

  it("sets help_seen_at once", async () => {
    await loadCorpus();
    const { token, player } = await signIn();
    await sql().all(`UPDATE players SET help_seen_at = '2020-01-01T00:00:00Z' WHERE id = $1`, [player.id]);
    const seen = await api("POST", "/api/help-seen", { token });
    assert.equal(seen.json?.help_seen_at, "2020-01-01T00:00:00.000Z");
  });

  it("keeps each server and direct messages separate", async () => {
    await loadCorpus();
    const { token, player, claims } = await signIn();
    await sql().all(
      `INSERT INTO session_guilds (session_id, guild_id, player_id) VALUES ($1, '999', $2)`,
      [claims.sid, player.id],
    );
    const solved = await api("POST", "/api/game/classic/guess", { token, guild: "111", body: { index: 0, guess_id: ANSWER_ID } });
    assert.equal(solved.json?.status, "finished");

    const other = await api("GET", "/api/game/classic", { token, guild: "999" });
    assert.notEqual(other.json?.status, "finished");
    assert.deepEqual(other.json?.entries, []);
    const otherDay = await api("GET", "/api/day", { token, guild: "999" });
    assert.equal((otherDay.json?.games as Record<string, { status: string }>).classic.status, "not_started");
    assert.deepEqual(otherDay.json?.streak, { daily: { current: 0, best: 0 } });
    const otherBoard = await api("GET", "/api/scoreboard?day=today", { token, guild: "999" });
    assert.deepEqual(otherBoard.json?.rows, []);

    const direct = await api("GET", "/api/day", { token });
    assert.equal((direct.json?.games as Record<string, { status: string }>).classic.status, "not_started");

    const replay = await api("POST", "/api/game/classic/guess", { token, guild: "999", body: { index: 0, guess_id: ANSWER_ID } });
    assert.equal(replay.json?.status, "finished");
    const home = await api("GET", "/api/scoreboard?day=today", { token, guild: "111" });
    assert.equal((home.json?.rows as unknown[]).length, 1);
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
    assert.equal((wrong.json?.prompt as { type: string; text?: string }).type, "classic");
    assert.equal((wrong.json?.prompt as { text?: string }).text, "Name the character");
    assert.equal(wrong.json?.box, null);
    assert.equal(wrong.text.includes(ANSWER_NAME), false);
    const claims = readToken(practiceId, "practice");
    const puzzle = await sql().one<{ payload: { characterId?: string; name?: string; trivia?: string } }>(
      "SELECT payload FROM puzzles WHERE id = $1",
      [claims?.puzzleId],
    );
    const practiceName = puzzle?.payload.name ?? "";
    assert.equal(practiceName.length > 0, true);
    assert.equal(wrong.text.includes(practiceName), false);
    assert.equal(wrong.text.includes("displayName"), false);
    if (puzzle?.payload.trivia) assert.equal((wrong.json?.prompt as { trivia?: string }).trivia, puzzle.payload.trivia);
    else assert.equal("trivia" in ((wrong.json?.prompt as object) ?? {}), false);
    const right = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceId, entries: [{ guess_id: "quo-1" }], guess: puzzle?.payload.characterId },
    });
    assert.equal(right.status, 200);
    assert.ok(right.json?.reveal);
    const games = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM games");
    assert.equal(Number(games?.count), 0);
  });
});

describe("quote hints", () => {
  it("serves first letter before the book and hides the speaker", async () => {
    await loadCorpus();
    const { token } = await signIn();
    const start = await api("GET", "/api/game/quote", { token, guild: "111" });
    assert.equal(start.status, 200);
    assert.deepEqual(start.json?.hints_unlocked, []);
    assert.equal(start.text.includes(ANSWER_NAME), false);
    assert.equal(start.text.includes("Genesis"), false);
    const first = await api("POST", "/api/game/quote/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "nilo-1" },
    });
    assert.deepEqual(first.json?.hints_unlocked, [{ id: "first_letter", value: "S" }]);
    assert.equal(first.text.includes("Seedra Fixture"), false);
    assert.equal(first.text.includes("Genesis"), false);
    const second = await api("POST", "/api/game/quote/guess", {
      token,
      guild: "111",
      body: { index: 1, guess_id: "pim-1" },
    });
    assert.deepEqual(second.json?.hints_unlocked, [{ id: "first_letter", value: "S" }]);
    assert.equal(second.text.includes("Genesis"), false);
    const third = await api("POST", "/api/game/quote/guess", {
      token,
      guild: "111",
      body: { index: 2, guess_id: "heb-1" },
    });
    assert.deepEqual(third.json?.hints_unlocked, [
      { id: "first_letter", value: "S" },
      { id: "book", value: "Genesis" },
    ]);
    assert.equal(third.text.includes("Seedra Fixture"), false);
    assert.equal(third.json?.reveal, undefined);
    const fourth = await api("POST", "/api/game/quote/guess", {
      token,
      guild: "111",
      body: { index: 3, guess_id: "quo-1" },
    });
    assert.deepEqual(fourth.json?.hints_unlocked, [
      { id: "first_letter", value: "S" },
      { id: "book", value: "Genesis" },
      { id: "chapter", value: "1" },
    ]);
    assert.equal(fourth.text.includes("Seedra Fixture"), false);
    const solved = await api("POST", "/api/game/quote/guess", {
      token,
      guild: "111",
      body: { index: 4, guess_id: "seedra-1" },
    });
    assert.equal((solved.json?.reveal as { answer?: string })?.answer, "Seedra Fixture");
    assert.equal(solved.json?.hints_unlocked && (solved.json?.hints_unlocked as unknown[]).length, 3);
  });
});

describe("practice classic lines", () => {
  it("shows trivia only when that puzzle has a line, and hides the name", async () => {
    const { today } = await loadCorpus();
    const yesterday = addDays(today, -1);
    const eligible = await eligibleIds("classic", today);
    const only = async (id: string) => {
      const seen = eligible.map((row) => row.id).filter((item) => item !== id);
      const response = await api("POST", "/api/practice/classic/next", { body: { seen_ids: seen } });
      assert.equal(response.status, 200, response.text);
      const claims = readToken(String(response.json?.practice_id), "practice");
      assert.equal(claims?.puzzleId, id);
      return response;
    };
    const seed = await only("seed-classic");
    assert.equal((seed.json?.prompt as { text?: string; trivia?: string }).text, "Name the character");
    assert.equal((seed.json?.prompt as { trivia?: string }).trivia, SEED_TRIVIA);
    assert.equal(seed.text.includes("Seedra Fixture"), false);
    const seedGuess = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: seed.json?.practice_id, entries: [], guess: "quo-1" },
    });
    assert.deepEqual(seedGuess.json?.hints_unlocked, []);
    assert.equal(seedGuess.text.includes("Seedra Fixture"), false);
    assert.equal(seedGuess.json?.reveal, undefined);
    const plain = await only(`classic-${yesterday}`);
    assert.equal("trivia" in ((plain.json?.prompt as object) ?? {}), false);
    const plainGuess = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: plain.json?.practice_id, entries: [], guess: "quo-1" },
    });
    assert.deepEqual(plainGuess.json?.hints_unlocked, []);
    assert.equal(plainGuess.text.includes("Tam Fixture"), false);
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
    assert.equal(entries.length, 123);
    assert.equal(entries.some((entry) => entry.id === "god" || entry.id === "holy-ghost" || entry.id === ANSWER_ID), false);
    assert.equal(entries.find((entry) => entry.id === "joseph")?.name, "Joseph");
    assert.equal(entries.find((entry) => entry.id === "joseph-of-nazareth")?.name, "Joseph the Carpenter");
    assert.equal(entries.find((entry) => entry.id === "joseph-of-arimathea")?.name, "Joseph of Arimathea");
    for (const entry of entries) {
      assert.equal("same_name_label" in entry, false);
      assert.equal("prominence" in entry, false);
      assert.equal("practice_seed" in entry, false);
      assert.equal("traits" in entry, false);
      assert.deepEqual(Object.keys(entry).sort(), ["aliases", "id", "name", "testament"]);
    }
  });

  it("accepts a pool id that is not in the census", async () => {
    await loadCorpus();
    const { token } = await signIn();
    const guess = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "moses" },
    });
    assert.equal(guess.status, 200, guess.text);
    const traits = (guess.json?.entries as Array<{ feedback: { traits: Record<string, { not_stated?: boolean }> } }>)[0].feedback.traits;
    assert.equal(traits.people?.not_stated, true);
    assert.equal(guess.text.includes(ANSWER_NAME), false);
  });
});
