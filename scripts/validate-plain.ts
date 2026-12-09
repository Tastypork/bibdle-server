import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { mergeContentParts, modeFilesFromParts, type ContentParts } from "../src/content/layout.ts";
import { formatContentReport } from "../src/content/report.ts";
import { scheduleMinDays } from "../src/content/import.ts";
import { validateContent } from "../src/content/validate.ts";
import { ContentError } from "../src/errors.ts";
import { laDateString } from "../src/time.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: npm run validate:plain -- <dir>");
  process.exit(2);
}

function fail(code: string): never {
  console.error(code);
  process.exit(1);
}

async function readJson(file: string, code: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    fail(code);
  }
}

async function loadBatch(batchDir: string): Promise<ContentParts> {
  let names: string[] = [];
  try {
    names = await readdir(batchDir);
  } catch {
    fail(`missing_input ${path.basename(batchDir)}`);
  }
  const parts: ContentParts = {
    classic: [],
    quote: [],
    emoji: [],
    verse: [],
    scriptureOrShakespeare: [],
    schedule: { schedule: [], practice_seed: {} },
    census: [],
    kjv: undefined,
    shakespeare: "",
  };
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const value = await readJson(path.join(batchDir, name), `missing_input ${name}`);
    if (name === "classic.json") parts.classic = value;
    else if (name === "quote.json") parts.quote = value;
    else if (name === "emoji.json") parts.emoji = value;
    else if (name === "verse.json") parts.verse = value;
    else if (name === "sss.json" || name === "scripture-or-shakespeare.json") parts.scriptureOrShakespeare = value;
    else if (name === "schedule.json") parts.schedule = value;
  }
  return parts;
}

try {
  const census = await readJson(path.join(dir, "census.json"), "missing_input census.json");
  const kjv = await readJson(path.join(dir, "kjv.json"), "missing_input kjv.json");
  let shakespeare = "";
  try {
    shakespeare = await readFile(path.join(dir, "pg100.txt"), "utf8");
  } catch {
    fail("missing_input pg100.txt");
  }
  const batches = [await loadBatch(path.join(dir, "puzzles", "m1"))];
  try {
    await readdir(path.join(dir, "puzzles", "m2"));
    batches.push(await loadBatch(path.join(dir, "puzzles", "m2")));
  } catch {
    // A tree with only m1 is still the same validator.
  }
  const merged = mergeContentParts(
    batches.map((batch, index) => ({
      ...batch,
      census: index === 0 ? census : [],
      kjv: index === 0 ? kjv : undefined,
      shakespeare: index === 0 ? shakespeare : "",
    })),
  );
  validateContent(modeFilesFromParts(merged), {
    today: laDateString(new Date()),
    minDays: scheduleMinDays(),
    requirePool: true,
  });
} catch (error) {
  if (error instanceof ContentError) {
    console.log(formatContentReport(error.problems));
    process.exit(1);
  }
  if (error instanceof Error && error.message.startsWith("missing_input")) {
    console.error(error.message);
    process.exit(1);
  }
  console.error("validate_failed");
  process.exit(1);
}
