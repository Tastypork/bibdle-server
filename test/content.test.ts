import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateAgeIdentity, recipientStanzaTypes } from "../src/content/age.ts";
import { extractRecipient } from "../src/content/age.ts";
import { decryptGzipped } from "../src/content/layout.ts";
import { importDirectory, scheduleMinDays } from "../src/content/import.ts";
import { CONTENT_CIPHERTEXT, GAME_CIPHERTEXT, encryptGzipped, encryptParts, mergeContentParts, modeFilesFromParts, partsFromModeFiles } from "../src/content/layout.ts";
import { createHash } from "node:crypto";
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

  it("requires scheduled character answers to be in the pool", () => {
    const fixture = buildCorpus({ ahead: 8 });
    assert.throws(
      () => validateContent(fixture.files, { today: fixture.today, minDays: 0, requirePool: true }),
      (error) => error instanceof ContentError && /outside the character pool/.test(error.message) && !/Zedek|Nilo|Rim/.test(error.message),
    );
    const pooled = buildCorpus({ poolAnswers: true, ahead: 8 });
    const result = validateContent(pooled.files, { today: pooled.today, minDays: 0, requirePool: true });
    assert.equal(result.puzzles.some((puzzle) => puzzle.payload.kind === "classic"), true);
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

  it("rejects trivia that names the answer and a quote speaker who shares the book", () => {
    const named = buildCorpus();
    const classic = named.files.find((file) => file.mode === "classic");
    const pool = (classic?.puzzles as Array<Record<string, unknown>>).find((puzzle) => puzzle.id === "pool-classic");
    if (!pool) throw new Error("missing fixture");
    pool.trivia = "SYNTH-LINE mentions Poolia Fixture";
    pool.display_name = "Yosef Fixture";
    assert.throws(
      () => validateContent(named.files, { today: named.today, minDays: 0 }),
      (error) =>
        error instanceof ContentError &&
        error.problems.includes("pool-classic trivia names the answer") &&
        !error.message.includes("Poolia") &&
        !error.message.includes("Yosef") &&
        !error.message.includes("SYNTH-LINE"),
    );
    const shown = buildCorpus();
    const shownClassic = shown.files.find((file) => file.mode === "classic");
    const shownPool = (shownClassic?.puzzles as Array<Record<string, unknown>>).find((puzzle) => puzzle.id === "pool-classic");
    if (!shownPool) throw new Error("missing fixture");
    shownPool.display_name = "Yosef Fixture";
    shownPool.trivia = "SYNTH-LINE mentions Yosef Fixture";
    assert.throws(
      () => validateContent(shown.files, { today: shown.today, minDays: 0 }),
      (error) =>
        error instanceof ContentError &&
        error.problems.includes("pool-classic trivia names the answer") &&
        !error.message.includes("Yosef") &&
        !error.message.includes("SYNTH-LINE"),
    );

    const quoted = buildCorpus();
    const quote = quoted.files.find((file) => file.mode === "quote");
    const census = quote?.census as Array<Record<string, unknown>>;
    census.push({
      id: "bookname-1",
      name: "Samuel",
      aliases: [],
      gender: "Male",
      first_ref: "Genesis 1:1",
      testament: "Old",
      prominence: 3,
      classic_supportable_v2: false,
    });
    const kjv = quote?.kjv as { verses: Record<string, string> };
    const line = "SYNTH-QUOTE pool rule line alpha bravo charlie delta";
    kjv.verses["1 Samuel 1:1"] = line;
    const seed = (quote?.puzzles as Array<Record<string, unknown>>).find((puzzle) => puzzle.id === "seed-quote");
    if (!seed) throw new Error("missing fixture");
    seed.speaker_id = "bookname-1";
    seed.speaker_name = "Samuel";
    seed.first_letter = "S";
    seed.book = "1 Samuel";
    seed.chapter = 1;
    seed.ref = "1 Samuel 1:1";
    seed.text = line;
    seed.word_count = line.trim().split(/\s+/).filter(Boolean).length;
    assert.throws(
      () => validateContent(quoted.files, { today: quoted.today, minDays: 0 }),
      (error) =>
        error instanceof ContentError &&
        error.problems.some((problem) => problem === "seed-quote quote speaker shares the book name") &&
        !error.message.includes("Samuel"),
    );
  });

  it("commits the classic trivia ciphertext without plaintext", async () => {
    const bytes = await readFile("content/trivia.classic.json.gz.age");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const superseded = new Set([
      "703429a1736d548751526f2e0af031e4a5229a03fb2ae2335e4435e5143dee08",
      "cd4330137ab2cdd3fe27b96b263b62d8c4ac000dcb5eb6d184a77c824f6a85d9",
      "2212c866b49913a05e6dd5793264259ff4a7dc9e113da635f5d0269686a02dd4",
      "b127d1e39f0598eae00ef8ce878f52d91270628f4495f41c37aaaa616534e3b7",
      "bd67b8e4c1ea3063a896ef940ab85d2890acadf36c3399ac04077bebc4908c8c",
    ]);
    assert.equal(superseded.has(hash), false);
    assert.equal(hash, "619cb131348c16dc090b9ecf08fb4ce291adbc530420c493c70662769e16ab99");
    assert.equal(Buffer.from(bytes).includes("classic_puzzle_lines"), false);
    assert.equal(Buffer.from(bytes).includes("display_name"), false);
    assert.equal(Buffer.from(bytes).includes("line_index"), false);
    assert.deepEqual(recipientStanzaTypes(bytes), ["X25519"]);
  });
});

describe("age round trip", () => {
  it("stores only the recorded trivia line from ciphertext", async () => {
    const { files } = buildCorpus();
    const { identity, recipient } = await generateAgeIdentity();
    const encrypted = await encryptParts(partsFromModeFiles(files), recipient);
    const bundle = {
      line_index_base: 0,
      characters: [
        {
          character_id: "seedra-app",
          display_name: "Seedra Fixture",
          trivia: [
            { text: "SYNTH-LINE-FIRST", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
            { text: "SYNTH-LINE-SECOND", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
          ],
        },
        {
          character_id: "poolia-app",
          display_name: "Poolia Fixture",
          trivia: [
            { text: "SYNTH-LINE-THIRD", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
            { text: "SYNTH-LINE-FOURTH", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
          ],
        },
      ],
      classic_puzzle_lines: [
        { puzzle_id: "seed-classic", batch: "m1", character_id: "seedra-1", trivia_character_id: "seedra-app", line_index: 0 },
        { puzzle_id: "pool-classic", batch: "m1", character_id: "poolia-1", trivia_character_id: "poolia-app", line_index: 1 },
      ],
    };
    const trivia = await encryptGzipped(Buffer.from(JSON.stringify(bundle)), recipient);
    assert.equal(Buffer.from(trivia).includes("SYNTH-LINE-FIRST"), false);
    assert.equal(Buffer.from(trivia).includes("REF-SENTINEL-DO-NOT-STORE"), false);
    const dir = await mkdtemp(path.join(tmpdir(), "bibdle-trivia-"));
    for (const name of CONTENT_CIPHERTEXT) await writeFile(path.join(dir, name), encrypted.get(name) as Uint8Array);
    await writeFile(path.join(dir, "trivia.classic.json.gz.age"), trivia);
    process.env.BIBDLE_PUZZLE_KEY = identity;
    process.env.BIBDLE_SCHEDULE_MIN_DAYS = "0";
    try {
      await importDirectory(dir, { requirePool: false });
    } finally {
      delete process.env.BIBDLE_PUZZLE_KEY;
      delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    }
    const rows = await sql().all<{ id: string; payload: { trivia?: string; name?: string } }>(
      "SELECT id, payload FROM puzzles WHERE mode = 'classic'",
    );
    const byId = new Map(rows.map((row) => [row.id, row.payload]));
    assert.equal(byId.get("seed-classic")?.trivia, "SYNTH-LINE-FIRST");
    assert.equal(byId.get("pool-classic")?.trivia, "SYNTH-LINE-FOURTH");
    const stored = JSON.stringify(rows);
    assert.equal(stored.includes("REF-SENTINEL-DO-NOT-STORE"), false);
    assert.equal(stored.includes("SYNTH-LINE-SECOND"), false);
    assert.equal(stored.includes("SYNTH-LINE-THIRD"), false);
    assert.equal(stored.includes("classic_puzzle_lines"), false);
    const unrecorded = rows.find((row) => row.payload.name === "Zedek Fixture");
    assert.ok(unrecorded);
    assert.equal(unrecorded.payload.trivia, undefined);
  });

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
      await importDirectory(dir, { requirePool: false });
    } finally {
      delete process.env.BIBDLE_PUZZLE_KEY;
      delete process.env.BIBDLE_SCHEDULE_MIN_DAYS;
    }
    const count = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
    assert.ok(Number(count?.count) > 0);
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
  await writePlainTree(valid, buildCorpus({ poolAnswers: true }).files);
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
      await importDirectory(root, { requirePool: false });
      const once = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
      await importDirectory(root, { requirePool: false });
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
