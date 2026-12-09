import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateAgeIdentity, recipientStanzaTypes } from "../src/content/age.ts";
import { extractRecipient } from "../src/content/age.ts";
import { decryptGzipped } from "../src/content/layout.ts";
import { contentTreeHash, ensureImported, importDirectory, scheduleMinDays, TRAIT_IMPORT_REVISION } from "../src/content/import.ts";
import { CONTENT_CIPHERTEXT, GAME_CIPHERTEXT, encryptParts, mergeContentParts, modeFilesFromParts, partsFromModeFiles } from "../src/content/layout.ts";
import { validateContent, type ModeFile } from "../src/content/validate.ts";
import { ContentError } from "../src/errors.ts";
import { sql } from "../src/db.ts";
import { buildCorpus, VERSE, VERSE_TWO } from "./corpus.ts";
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

  it("accepts a scripture-or-shakespeare display split and a line count", () => {
    const { today, files } = buildCorpus();
    const shakespeare = files.find((file) => file.mode === "shakespeare");
    const puzzle = (shakespeare?.puzzles as Array<Record<string, unknown>>).find((item) => item.practice_seed !== true);
    if (!puzzle) throw new Error("fixture is missing a scripture-or-shakespeare puzzle");
    puzzle.split = "2 Scripture, 1 Shakespeare";
    const result = validateContent(files, { today, minDays: 30 });
    assert.equal(result.puzzles.some((item) => item.id === puzzle.id), true);
    puzzle.split = "1 Scripture, 2 Shakespeare";
    assert.throws(
      () => validateContent(files, { today, minDays: 30 }),
      (error) => error instanceof ContentError && /split does not match the rounds/.test(error.message),
    );
  });

  it("checks quote and verse text against the referenced verse range", () => {
    const { today, files } = buildCorpus();
    const quote = files.find((file) => file.mode === "quote");
    const quotePuzzle = (quote?.puzzles as Array<Record<string, unknown>>)[0];
    quotePuzzle.ref = "Exodus 1:1";
    assert.throws(
      () => validateContent(files, { today, minDays: 0 }),
      (error) => error instanceof ContentError && /not an exact substring of the canonical KJV/.test(error.message),
    );
    const again = buildCorpus();
    const verse = again.files.find((file) => file.mode === "verse");
    const versePuzzle = (verse?.puzzles as Array<Record<string, unknown>>)[0];
    versePuzzle.ref = "Genesis 1:1-2";
    versePuzzle.text = `${VERSE} ${VERSE_TWO}`;
    versePuzzle.word_count = `${VERSE} ${VERSE_TWO}`.trim().split(/\s+/).filter(Boolean).length;
    const joined = validateContent(again.files, { today: again.today, minDays: 0 });
    assert.equal(joined.puzzles.some((item) => item.id === versePuzzle.id), true);
    versePuzzle.text = `${VERSE}\n${VERSE_TWO}`;
    versePuzzle.word_count = `${VERSE}\n${VERSE_TWO}`.trim().split(/\s+/).filter(Boolean).length;
    assert.throws(
      () => validateContent(again.files, { today: again.today, minDays: 0 }),
      (error) => error instanceof ContentError && /does not equal the referenced verses/.test(error.message),
    );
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

  it("keeps out-of-pool traits through ciphertext and re-reads them when the trait revision is old", async () => {
    const { files } = buildCorpus();
    const { identity, recipient } = await generateAgeIdentity();
    const encrypted = await encryptParts(partsFromModeFiles(files), recipient);
    const dir = await mkdtemp(path.join(tmpdir(), "bibdle-traits-"));
    for (const [name, bytes] of encrypted) await writeFile(path.join(dir, name), bytes);
    const hash = await contentTreeHash(dir);
    const previousContent = process.env.BIBDLE_CONTENT_DIR;
    const previousKey = process.env.BIBDLE_PUZZLE_KEY;
    const previousMin = process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    process.env.BIBDLE_PUZZLE_KEY = identity;
    process.env.BIBDLE_SCHEDULE_MIN_DAYS = "0";
    process.env.BIBDLE_CONTENT_DIR = dir;
    try {
      await importDirectory(dir, { hash });
      const stored = await sql().one<{ roles: string[] | null; tribe_or_nation: string | null; era: string | null; trait_revision: number }>(
        `SELECT c.roles, c.tribe_or_nation, c.era, i.trait_revision
         FROM characters c, content_imports i
         WHERE c.id = 'dinah' AND i.content_hash = $1`,
        [hash],
      );
      assert.deepEqual(stored?.roles, ["Other"]);
      assert.equal(stored?.tribe_or_nation, "Hebrew");
      assert.equal(stored?.era, "Patriarchs");
      assert.equal(Number(stored?.trait_revision), TRAIT_IMPORT_REVISION);
      const overlay = await sql().one<{ roles: string[] | null }>(`SELECT roles FROM characters WHERE id = 'heb-1'`);
      assert.deepEqual(overlay?.roles, ["Prophet"]);

      await sql().all(`UPDATE characters SET roles = NULL, tribe_or_nation = NULL, era = NULL WHERE id = 'dinah'`);
      await sql().all(`UPDATE content_imports SET trait_revision = 0 WHERE content_hash = $1`, [hash]);
      await ensureImported();
      const restored = await sql().one<{ roles: string[] | null; tribe_or_nation: string | null; era: string | null; trait_revision: number }>(
        `SELECT c.roles, c.tribe_or_nation, c.era, i.trait_revision
         FROM characters c, content_imports i
         WHERE c.id = 'dinah' AND i.content_hash = $1`,
        [hash],
      );
      assert.deepEqual(restored?.roles, ["Other"]);
      assert.equal(restored?.tribe_or_nation, "Hebrew");
      assert.equal(restored?.era, "Patriarchs");
      assert.equal(Number(restored?.trait_revision), TRAIT_IMPORT_REVISION);
    } finally {
      if (previousContent === undefined) delete process.env.BIBDLE_CONTENT_DIR;
      else process.env.BIBDLE_CONTENT_DIR = previousContent;
      if (previousKey === undefined) delete process.env.BIBDLE_PUZZLE_KEY;
      else process.env.BIBDLE_PUZZLE_KEY = previousKey;
      if (previousMin === undefined) delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
      else process.env.BIBDLE_SCHEDULE_MIN_DAYS = previousMin;
    }
  });

  it("commits the public recipient and skips import when the private key is unset", async () => {
    const text = await readFile("content/recipient.txt", "utf8");
    assert.equal(text.trim(), "age1tqh7a0xzumxecffu03xd0qfpjn8a3y83mdl25c6sa4acqnyvsgls7utayg");
    assert.equal(text.split(/\n/).some((line) => line.trim().startsWith("AGE-SECRET-KEY")), false);
    assert.equal(extractRecipient(text), text.trim());
    delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    assert.equal(scheduleMinDays(), 0);
    const { today, files } = buildCorpus({ ahead: 5 });
    const relaxed = validateContent(files, { today, minDays: scheduleMinDays() });
    assert.ok(relaxed.warnings.some((warning) => warning.includes("under 120")));
  });

  it("commits every age file to exactly one X25519 recipient", async () => {
    const files = await agePaths("content");
    assert.ok(files.length > 0);
    for (const file of files) {
      const types = recipientStanzaTypes(await readFile(file));
      assert.deepEqual(types, ["X25519"], file);
    }
  });

  it("encrypts with only the configured throwaway recipient and decrypts with that identity", async () => {
    const { identity, recipient } = await generateAgeIdentity();
    const root = await mkdtemp(path.join(tmpdir(), "bibdle-encrypt-"));
    const input = path.join(root, "plain");
    const out = path.join(root, "cipher");
    const pubkey = path.join(root, "recipient.txt");
    await mkdir(input);
    const marker = { marker: "throwaway-fixture" };
    const encoded = JSON.stringify(marker);
    for (const name of [
      "classic.json",
      "quote.json",
      "emoji.json",
      "verse.json",
      "scripture-or-shakespeare.json",
      "schedule.json",
      "census.json",
      "kjv.json",
    ]) {
      await writeFile(path.join(input, name), encoded);
    }
    await writeFile(path.join(input, "pg100.txt"), "throwaway-bard");
    await writeFile(pubkey, `${recipient}\n`);
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/encrypt.ts", "--input", input, "--out", out, "--pubkey", pubkey],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.includes("AGE-SECRET-KEY"), false);
    assert.equal(result.stderr.includes("AGE-SECRET-KEY"), false);
    assert.equal(result.stdout.includes(recipient), false);
    const written = (await readdir(out)).filter((name) => name.endsWith(".age")).sort();
    assert.ok(written.length > 0);
    for (const name of written) {
      const bytes = await readFile(path.join(out, name));
      assert.deepEqual(recipientStanzaTypes(bytes), ["X25519"], name);
      assert.equal(Buffer.from(bytes).includes(identity), false);
      assert.equal(Buffer.from(bytes).includes(recipient), false);
      const plain = Buffer.from(await decryptGzipped(bytes, identity)).toString("utf8");
      const expected = name === "pg100.txt.gz.age" ? "throwaway-bard" : encoded;
      assert.equal(plain, expected);
    }
  });
});

it("prints validate:plain codes without passage text", async () => {
  const valid = await mkdtemp(path.join(tmpdir(), "bibdle-plain-"));
  await writePlainTree(valid, buildCorpus().files);
  const ok = spawnSync(process.execPath, ["--import", "tsx", "scripts/validate-plain.ts", valid], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.includes(VERSE), false);

  const broken = buildCorpus({ unlabeledTwins: true, ahead: 40 });
  const badDir = await mkdtemp(path.join(tmpdir(), "bibdle-plain-bad-"));
  await writePlainTree(badDir, broken.files);
  const failed = spawnSync(process.execPath, ["--import", "tsx", "scripts/validate-plain.ts", badDir], { encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /shared_label \d+ ada-elder ada-younger/);
  assert.equal(failed.stdout.includes("Ada"), false);
  assert.equal(failed.stdout.includes(VERSE), false);
});

async function writePlainTree(dir: string, files: ModeFile[]): Promise<void> {
  const parts = partsFromModeFiles(files);
  await mkdir(path.join(dir, "puzzles", "m1"), { recursive: true });
  await writeFile(path.join(dir, "census.json"), JSON.stringify(parts.census));
  await writeFile(path.join(dir, "kjv.json"), JSON.stringify(parts.kjv));
  await writeFile(path.join(dir, "pg100.txt"), parts.shakespeare);
  const named: Array<[string, unknown]> = [
    ["classic.json", parts.classic],
    ["quote.json", parts.quote],
    ["emoji.json", parts.emoji],
    ["verse.json", parts.verse],
    ["sss.json", parts.scriptureOrShakespeare],
    ["schedule.json", parts.schedule],
  ];
  for (const [name, value] of named) await writeFile(path.join(dir, "puzzles", "m1", name), JSON.stringify(value));
}

async function agePaths(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await agePaths(full)));
    else if (entry.name.endsWith(".age")) found.push(full);
  }
  return found.sort();
}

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
