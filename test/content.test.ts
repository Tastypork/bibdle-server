import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateAgeIdentity } from "../src/content/age.ts";
import { extractRecipient } from "../src/content/age.ts";
import { importDirectory, scheduleMinDays } from "../src/content/import.ts";
import { CONTENT_CIPHERTEXT, GAME_CIPHERTEXT, encryptParts, mergeContentParts, modeFilesFromParts, partsFromModeFiles } from "../src/content/layout.ts";
import { validateContent, type ModeFile } from "../src/content/validate.ts";
import { ContentError } from "../src/errors.ts";
import { sql } from "../src/db.ts";
import { buildCorpus } from "./corpus.ts";
import { useDatabase } from "./harness.ts";

useDatabase();

describe("content validation", () => {
  it("warns under 120 days and accepts a horizon of at least 30", () => {
    const { today, files } = buildCorpus();
    const result = validateContent(files, { today, minDays: 30 });
    assert.ok(result.warnings.some((warning) => warning.includes("under 120")));
    assert.equal(result.puzzles.some((puzzle) => puzzle.practiceSeed && puzzle.day), false);
  });

  it("fails under 30 days unless the minimum is lowered", () => {
    const { today, files } = buildCorpus({ ahead: 5 });
    assert.throws(
      () => validateContent(files, { today, minDays: 30 }),
      (error) => error instanceof ContentError && /under the minimum 30/.test(error.message),
    );
    const relaxed = validateContent(files, { today, minDays: 5 });
    assert.ok(relaxed.warnings.some((warning) => warning.includes("under 120")));
  });

  it("rejects a scripture mismatch, a psalm title, a scheduled seed, a disputed classic, and an unlabeled alias", () => {
    const expectFail = (options: Parameters<typeof buildCorpus>[0], pattern: RegExp) => {
      const { today, files } = buildCorpus(options);
      assert.throws(
        () => validateContent(files, { today, minDays: 30 }),
        (error) => error instanceof ContentError && pattern.test(error.message),
      );
    };
    expectFail({ scripture: "mismatch" }, /not an exact substring of the canonical KJV/);
    expectFail({ scripture: "apostrophe" }, /not an exact substring of the canonical KJV/);
    expectFail({ scripture: "psalm-title" }, /psalm title/);
    expectFail({ scheduleSeed: true }, /daily schedule/);
    expectFail({ disputedClassic: true }, /not classic-supportable/);
    expectFail({ unlabeledTwins: true }, /same-name label/);
  });
});

describe("age round trip", () => {
  it("encrypts the gzip layout with a throwaway key and imports it", async () => {
    const { files } = buildCorpus();
    const { identity, recipient } = await generateAgeIdentity();
    const encrypted = await encryptParts(partsFromModeFiles(files), recipient);
    const dir = await mkdtemp(path.join(tmpdir(), "bibdle-age-"));
    const { writeFile } = await import("node:fs/promises");
    for (const [name, bytes] of encrypted) {
      await writeFile(path.join(dir, name), bytes);
      assert.equal(Buffer.from(bytes).includes("FAKE-KJV"), false);
      assert.equal(Buffer.from(bytes).includes("Zedek Fixture"), false);
      assert.equal(Buffer.from(bytes).includes(identity), false);
    }
    process.env.BIBDLE_PUZZLE_KEY = identity;
    process.env.BIBDLE_SCHEDULE_MIN_DAYS = "30";
    try {
      await importDirectory(dir);
    } finally {
      delete process.env.BIBDLE_PUZZLE_KEY;
      delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    }
    const count = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
    assert.ok(Number(count?.count) > 0);
  });

  it("commits the public recipient and skips import when the private key is unset", async () => {
    const text = await readFile("content/recipient.txt", "utf8");
    assert.equal(text.trim(), "age1d4l9gajsu4krs85w0ygzth8pw5zs6zf78dqy74qz9v6s7s55wqjscvyv6u");
    assert.equal(text.split(/\n/).some((line) => line.trim().startsWith("AGE-SECRET-KEY")), false);
    assert.equal(extractRecipient(text), text.trim());
    delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    assert.equal(scheduleMinDays(), 0);
    const { today, files } = buildCorpus({ ahead: 5 });
    const relaxed = validateContent(files, { today, minDays: scheduleMinDays() });
    assert.ok(relaxed.warnings.some((warning) => warning.includes("under 120")));
  });
});

function puzzleCount(files: ModeFile[]): number {
  return files.reduce((sum, file) => sum + (Array.isArray(file.puzzles) ? file.puzzles.length : 0), 0);
}

function retag(files: ModeFile[], prefix: string): ModeFile[] {
  const copy = structuredClone(files);
  for (const file of copy) {
    if (Array.isArray(file.puzzles)) {
      for (const puzzle of file.puzzles) {
        if (puzzle && typeof puzzle === "object" && "id" in puzzle && typeof puzzle.id === "string") puzzle.id = prefix + puzzle.id;
      }
    }
    if (Array.isArray(file.schedule)) {
      for (const row of file.schedule) {
        if (row && typeof row === "object" && "puzzle_id" in row && typeof row.puzzle_id === "string") {
          row.puzzle_id = prefix + row.puzzle_id;
        }
      }
    }
    if (Array.isArray(file.seed_ids)) file.seed_ids = file.seed_ids.map((id) => (typeof id === "string" ? prefix + id : id));
  }
  return copy;
}

function merged(batches: ModeFile[][]): ModeFile[] {
  return modeFilesFromParts(mergeContentParts(batches.map((files) => partsFromModeFiles(files))));
}

describe("multi-batch merge", () => {
  it("merges two batches and re-imports without duplicating rows", async () => {
    const first = buildCorpus({ today: "2026-06-01", ahead: 5 });
    const second = retag(buildCorpus({ today: "2027-08-01", ahead: 5 }).files, "m2-");
    const files = merged([first.files, second]);
    const result = validateContent(files, { today: "2026-06-01", minDays: 0 });
    assert.equal(result.puzzles.length, puzzleCount(first.files) + puzzleCount(second));
    const days = new Set(result.puzzles.map((puzzle) => puzzle.day).filter((day): day is string => Boolean(day)));
    assert.equal(days.has("2026-06-01"), true);
    assert.equal(days.has("2027-08-01"), true);

    const { identity, recipient } = await generateAgeIdentity();
    const root = await mkdtemp(path.join(tmpdir(), "bibdle-batches-"));
    const firstEncrypted = await encryptParts(partsFromModeFiles(first.files), recipient);
    const secondEncrypted = await encryptParts(partsFromModeFiles(second), recipient);
    for (const name of CONTENT_CIPHERTEXT) await writeFile(path.join(root, name), firstEncrypted.get(name) as Uint8Array);
    await mkdir(path.join(root, "m2"));
    for (const name of GAME_CIPHERTEXT) {
      const bytes = secondEncrypted.get(name) as Uint8Array;
      assert.equal(Buffer.from(bytes).includes("FAKE-KJV"), false);
      await writeFile(path.join(root, "m2", name), bytes);
    }
    process.env.BIBDLE_PUZZLE_KEY = identity;
    process.env.BIBDLE_SCHEDULE_MIN_DAYS = "0";
    try {
      await importDirectory(root);
      const once = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
      await importDirectory(root);
      const twice = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
      assert.equal(Number(once?.count), result.puzzles.length);
      assert.equal(Number(twice?.count), Number(once?.count));
    } finally {
      delete process.env.BIBDLE_PUZZLE_KEY;
      delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    }
  });

  it("fails when a puzzle id repeats across batches", () => {
    const first = buildCorpus({ today: "2026-06-01", ahead: 5 });
    const second = retag(buildCorpus({ today: "2027-08-01", ahead: 5 }).files, "m2-");
    const classic = second.find((file) => file.mode === "classic");
    const puzzles = classic?.puzzles as { id: string }[];
    const stolen = (first.files.find((file) => file.mode === "classic")?.puzzles as { id: string }[])[0].id;
    const previous = puzzles[0].id;
    puzzles[0].id = stolen;
    for (const row of classic?.schedule as { puzzle_id: string }[]) {
      if (row.puzzle_id === previous) row.puzzle_id = stolen;
    }
    assert.throws(
      () => validateContent(merged([first.files, second]), { today: "2026-06-01", minDays: 0 }),
      (error) => error instanceof ContentError && /Duplicate puzzle ids/.test(error.message),
    );
  });

  it("fails when a schedule date repeats for a game", () => {
    const first = buildCorpus({ today: "2026-06-01", ahead: 5 });
    const second = retag(buildCorpus({ today: "2027-08-01", ahead: 5 }).files, "m2-");
    const classic = second.find((file) => file.mode === "classic");
    const row = (classic?.schedule as { date_pt: string }[])[0];
    row.date_pt = ((first.files.find((file) => file.mode === "classic")?.schedule as { date_pt: string }[])[0]).date_pt;
    assert.throws(
      () => validateContent(merged([first.files, second]), { today: "2026-06-01", minDays: 0 }),
      (error) => error instanceof ContentError && /Duplicate schedule date/.test(error.message),
    );
  });
});
