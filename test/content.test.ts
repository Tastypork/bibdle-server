import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateAgeIdentity } from "../src/content/age.ts";
import { extractRecipient } from "../src/content/age.ts";
import { importDirectory, scheduleMinDays } from "../src/content/import.ts";
import { encryptParts, partsFromModeFiles } from "../src/content/layout.ts";
import { validateContent } from "../src/content/validate.ts";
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
