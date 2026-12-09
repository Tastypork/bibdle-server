import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contentDirectory, contentImportHash, contentImportKey, contentTreeHash, IMPORT_REVISION, importPlaintext } from "../src/content/import.ts";
import { sql } from "../src/db.ts";
import { dayState, submitGuess } from "../src/game/service.ts";
import { eligibleIds, nextPractice } from "../src/game/practice.ts";
import { healthReport } from "../src/health.ts";
import { MODES, publicMode } from "../src/modes.ts";
import { DAY_ONE, laDateString, laMidnightUtc, puzzleNumberForDay } from "../src/time.ts";
import { buildCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

useDatabase();

const PUBLIC_MODES = ["classic", "quote", "emoji", "verse", "scripture-or-shakespeare"] as const;

function noon(day: string): Date {
  const date = new Date(laMidnightUtc(day).getTime() + 12 * 60 * 60 * 1000);
  assert.equal(laDateString(date), day);
  return date;
}

async function storedNumber(mode: string, day: string): Promise<number | null> {
  const row = await sql().one<{ puzzle_number: number | null; day: string }>(
    `SELECT puzzle_number, day::text AS day FROM puzzles WHERE mode = $1 AND day = $2::date`,
    [mode, day],
  );
  assert.equal(row?.day, day);
  return row?.puzzle_number === null || row?.puzzle_number === undefined ? null : Number(row.puzzle_number);
}

describe("anchored puzzle numbers", () => {
  it("mixes the ciphertext tree hash with the import revision and DAY_ONE", async () => {
    const tree = await contentTreeHash(contentDirectory());
    const key = contentImportKey(tree, IMPORT_REVISION);
    assert.equal(IMPORT_REVISION.includes(DAY_ONE), true);
    assert.equal(contentImportKey(tree, IMPORT_REVISION), key);
    assert.equal(await contentImportHash(contentDirectory(), IMPORT_REVISION), key);
    assert.equal(await contentImportHash(contentDirectory()), key);
    const otherDay = IMPORT_REVISION.replace(DAY_ONE, "2026-12-10");
    assert.notEqual(otherDay, IMPORT_REVISION);
    assert.notEqual(contentImportKey(tree, otherDay), key);
    assert.notEqual(contentImportKey(tree, `${IMPORT_REVISION}:2`), key);
    assert.notEqual(key, tree);
  });

  it("numbers 2026-12-09 as 1 and the next day as 2, including across Los Angeles midnight", () => {
    assert.equal(DAY_ONE, "2026-12-09");
    assert.equal(puzzleNumberForDay("2026-12-07"), -1);
    assert.equal(puzzleNumberForDay("2026-12-08"), 0);
    assert.equal(puzzleNumberForDay("2026-12-09"), 1);
    assert.equal(puzzleNumberForDay("2026-12-10"), 2);
    const midnight = laMidnightUtc("2026-12-10");
    const before = new Date(midnight.getTime() - 1000);
    const after = new Date(midnight.getTime() + 1000);
    assert.equal(laDateString(before), "2026-12-09");
    assert.equal(laDateString(after), "2026-12-10");
    assert.equal(puzzleNumberForDay(laDateString(before)), 1);
    assert.equal(puzzleNumberForDay(laDateString(after)), 2);
  });

  it("stores the anchor number for every mode, keeps dates, and survives re-import", async () => {
    const built = buildCorpus({ today: "2026-12-08", ahead: 8 });
    for (const file of built.files) {
      const schedule = file.schedule as Array<Record<string, unknown>>;
      schedule.forEach((row, index) => {
        if (file.mode === "quote") delete row.test_puzzle_number;
        else row.test_puzzle_number = 5000 + index + (file.mode === "classic" ? 0 : 17);
      });
    }
    await importPlaintext(built.files, { today: "2026-12-08", minDays: 0 });

    for (const mode of MODES) {
      assert.equal(await storedNumber(mode, "2026-12-07"), -1);
      assert.equal(await storedNumber(mode, "2026-12-08"), 0);
      assert.equal(await storedNumber(mode, "2026-12-09"), 1);
      assert.equal(await storedNumber(mode, "2026-12-10"), 2);
      const row = await sql().one<{ day: string; puzzle_number: number }>(
        `SELECT day::text AS day, puzzle_number FROM puzzles WHERE id = $1`,
        [`${mode}-2026-12-09`],
      );
      assert.equal(row?.day, "2026-12-09");
      assert.equal(Number(row?.puzzle_number), 1);
    }
    const seed = await sql().one<{ puzzle_number: number | null }>(
      `SELECT puzzle_number FROM puzzles WHERE id = 'seed-classic'`,
    );
    assert.equal(seed?.puzzle_number, null);

    const eligible = await eligibleIds("classic", "2026-12-09");
    const eligibleDays = new Set(eligible.map((row) => row.day));
    assert.equal(eligibleDays.has("2026-12-07"), true);
    assert.equal(eligibleDays.has("2026-12-08"), true);
    assert.equal(eligibleDays.has("2026-12-09"), false);
    assert.equal(eligibleDays.has("2026-12-10"), false);
    const practice = await nextPractice("classic", [], noon("2026-12-09"));
    assert.equal(typeof practice.practice_id, "string");

    await importPlaintext(built.files, { today: "2026-12-08", minDays: 0 });
    for (const mode of MODES) {
      assert.equal(await storedNumber(mode, "2026-12-09"), 1);
      assert.equal(await storedNumber(mode, "2026-12-10"), 2);
      assert.equal(await storedNumber(mode, "2026-12-07"), -1);
    }

    const now = noon("2026-12-09");
    const { player } = await signIn();
    const day = await dayState(player.id, now);
    assert.equal(day.date_pt, "2026-12-09");
    assert.equal(Number(day.puzzle_number), 1);
    assert.equal(day.next_reset_at, laMidnightUtc("2026-12-10").toISOString());
    const played = await submitGuess({ playerId: player.id, mode: "classic", index: 0, guess: "nilo-1", now });
    assert.equal(played.view.puzzle_number, 1);
    const game = await sql().one<{ puzzle_number: number; day: string }>(
      `SELECT puzzle_number, day::text AS day FROM games WHERE player_id = $1 AND mode = 'classic'`,
      [player.id],
    );
    assert.equal(game?.day, "2026-12-09");
    assert.equal(Number(game?.puzzle_number), 1);

    const midnight = laMidnightUtc("2026-12-10");
    const before = await healthReport(undefined, new Date(midnight.getTime() - 1000));
    const onDay = await healthReport(undefined, noon("2026-12-09"));
    const nextDay = await healthReport(undefined, noon("2026-12-10"));
    const after = await healthReport(undefined, new Date(midnight.getTime() + 1000));
    for (const report of [before, onDay]) {
      assert.equal(report.today?.date_pt, "2026-12-09");
      for (const slug of PUBLIC_MODES) assert.equal(report.today?.puzzle_numbers[slug], 1);
    }
    for (const report of [nextDay, after]) {
      assert.equal(report.today?.date_pt, "2026-12-10");
      for (const slug of PUBLIC_MODES) assert.equal(report.today?.puzzle_numbers[slug], 2);
    }
    assert.deepEqual(Object.keys(onDay.today?.puzzle_numbers ?? {}).sort(), [...PUBLIC_MODES].sort());
    assert.equal("shakespeare" in (onDay.today?.puzzle_numbers ?? {}), false);

    const response = await api("GET", "/api/health");
    assert.equal(response.status, 200);
    const today = response.json?.today as { date_pt: string; puzzle_numbers: Record<string, number | null> };
    const wall = laDateString(new Date());
    assert.equal(today.date_pt, wall);
    for (const slug of PUBLIC_MODES) {
      const mode = slug === "scripture-or-shakespeare" ? "shakespeare" : slug;
      assert.equal(today.puzzle_numbers[slug], await storedNumber(mode, wall));
      assert.equal(today.puzzle_numbers[slug], puzzleNumberForDay(wall));
    }
    assert.equal(response.text.includes("FAKE-KJV"), false);
    assert.equal(response.text.includes("postgres://"), false);
    assert.equal(response.text.includes(publicMode("shakespeare")), true);
  });
});
