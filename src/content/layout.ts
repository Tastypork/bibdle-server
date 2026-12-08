import { gzipSync, gunzipSync } from "node:zlib";
import { armor, Decrypter, Encrypter } from "age-encryption";
import { extractIdentity } from "./age.ts";
import type { ModeFile } from "./validate.ts";
import { parseMode, type Mode } from "../modes.ts";

/** Game ciphertext. Later batches such as content/m2 carry these files and no shared corpus. */
export const GAME_CIPHERTEXT = [
  "classic.json.gz.age",
  "quote.json.gz.age",
  "emoji.json.gz.age",
  "verse.json.gz.age",
  "scripture-or-shakespeare.json.gz.age",
  "schedule.json.gz.age",
] as const;

/** Ciphertext committed in content/. Each file is gzip, then age. */
export const CONTENT_CIPHERTEXT = [
  ...GAME_CIPHERTEXT,
  "census.json.gz.age",
  "kjv.json.gz.age",
  "pg100.txt.gz.age",
] as const;

const MODE_FILE: Record<Mode, string> = {
  classic: "classic.json.gz.age",
  quote: "quote.json.gz.age",
  emoji: "emoji.json.gz.age",
  verse: "verse.json.gz.age",
  shakespeare: "scripture-or-shakespeare.json.gz.age",
};

export type ContentParts = {
  classic: unknown;
  quote: unknown;
  emoji: unknown;
  verse: unknown;
  scriptureOrShakespeare: unknown;
  schedule: unknown;
  census: unknown;
  kjv: unknown;
  shakespeare: string;
};

export async function encryptGzipped(plain: Uint8Array, recipient: string): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter.encrypt(gzipSync(plain));
}

export async function decryptGzipped(ciphertext: Uint8Array, identity: string): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(extractIdentity(identity));
  const header = Buffer.from(ciphertext.subarray(0, 24)).toString("utf8");
  const payload = header.startsWith("-----BEGIN AGE")
    ? armor.decode(Buffer.from(ciphertext).toString("utf8"))
    : ciphertext;
  const decrypted = await decrypter.decrypt(payload, "uint8array");
  return gunzipSync(decrypted);
}

export function encodeJson(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value));
}

export function encodeText(value: string): Uint8Array {
  return Buffer.from(value);
}

export async function encryptParts(parts: ContentParts, recipient: string): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const jsonFiles: Array<[string, unknown]> = [
    ["classic.json.gz.age", parts.classic],
    ["quote.json.gz.age", parts.quote],
    ["emoji.json.gz.age", parts.emoji],
    ["verse.json.gz.age", parts.verse],
    ["scripture-or-shakespeare.json.gz.age", parts.scriptureOrShakespeare],
    ["schedule.json.gz.age", parts.schedule],
    ["census.json.gz.age", parts.census],
    ["kjv.json.gz.age", parts.kjv],
  ];
  for (const [name, value] of jsonFiles) {
    files.set(name, await encryptGzipped(encodeJson(value), recipient));
  }
  files.set("pg100.txt.gz.age", await encryptGzipped(encodeText(parts.shakespeare), recipient));
  return files;
}

export function partsFromModeFiles(files: ModeFile[]): ContentParts {
  const byMode = new Map(files.map((file) => [parseMode(file.mode), file]));
  const puzzles = (mode: Mode) => byMode.get(mode)?.puzzles ?? [];
  const schedule = files.flatMap((file) => (Array.isArray(file.schedule) ? file.schedule : []));
  const practiceSeed: Record<string, string[]> = {};
  for (const file of files) {
    const mode = parseMode(file.mode);
    if (!mode) continue;
    const slug = mode === "shakespeare" ? "scripture-or-shakespeare" : mode;
    practiceSeed[slug] = Array.isArray(file.seed_ids) ? file.seed_ids.filter((id): id is string => typeof id === "string") : [];
  }
  const shared = files.find((file) => file.kjv) ?? files[0];
  const bard = files.find((file) => typeof file.shakespeare === "string");
  return {
    classic: puzzles("classic"),
    quote: puzzles("quote"),
    emoji: puzzles("emoji"),
    verse: puzzles("verse"),
    scriptureOrShakespeare: puzzles("shakespeare"),
    schedule: { schedule, practice_seed: practiceSeed },
    census: bundledCensus(files),
    kjv: shared?.kjv,
    shakespeare: typeof bard?.shakespeare === "string" ? bard.shakespeare : "",
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function puzzleArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (record && Array.isArray(record.puzzles)) return record.puzzles;
  return [];
}

function censusArray(value: unknown): unknown[] {
  return splitCensus(value).census;
}

/** Census rows, plus trait records when they travel beside the census instead of on it. */
export function splitCensus(value: unknown): { census: unknown[]; characters: unknown[] } {
  if (Array.isArray(value)) return { census: value, characters: [] };
  const record = asRecord(value);
  if (!record) return { census: [], characters: [] };
  const census = Array.isArray(record.census)
    ? (record.census as unknown[])
    : Array.isArray(record.people)
      ? (record.people as unknown[])
      : Array.isArray(record.characters)
        ? (record.characters as unknown[])
        : [];
  const characters =
    Array.isArray(record.characters) && record.characters !== census ? (record.characters as unknown[]) : [];
  return { census, characters };
}

function bundledCensus(files: ModeFile[]): unknown {
  const census = files.find((file) => file.census !== undefined)?.census ?? [];
  const characters = files.find((file) => Array.isArray(file.characters) && file.characters.length > 0)?.characters;
  if (!characters) return census;
  return { census: censusArray(census), characters };
}

export function modeFilesFromParts(parts: ContentParts): ModeFile[] {
  const scheduleRecord = asRecord(parts.schedule);
  const rows = Array.isArray(parts.schedule)
    ? parts.schedule
    : scheduleRecord && Array.isArray(scheduleRecord.schedule)
      ? scheduleRecord.schedule
      : [];
  const practiceSeed = scheduleRecord && asRecord(scheduleRecord.practice_seed)
    ? (scheduleRecord.practice_seed as Record<string, unknown>)
    : {};
  const modes: Mode[] = ["classic", "quote", "emoji", "verse", "shakespeare"];
  const puzzles: Record<Mode, unknown> = {
    classic: parts.classic,
    quote: parts.quote,
    emoji: parts.emoji,
    verse: parts.verse,
    shakespeare: parts.scriptureOrShakespeare,
  };
  const census = splitCensus(parts.census);
  return modes.map((mode) => {
    const slug = mode === "shakespeare" ? "scripture-or-shakespeare" : mode;
    const listed = practiceSeed[slug] ?? practiceSeed[mode] ?? practiceSeed[mode === "shakespeare" ? "sss" : slug];
    const fromList = Array.isArray(listed) ? listed.filter((id): id is string => typeof id === "string") : [];
    const flagged = puzzleArray(puzzles[mode])
      .filter((puzzle) => asRecord(puzzle)?.practice_seed === true && typeof asRecord(puzzle)?.id === "string")
      .map((puzzle) => String(asRecord(puzzle)?.id));
    const modeRows = rows.filter((row) => parseMode(typeof asRecord(row)?.game === "string" ? String(asRecord(row)?.game) : "") === mode);
    return {
      mode: slug,
      puzzles: puzzleArray(puzzles[mode]),
      schedule: modeRows,
      seed_ids: [...new Set([...fromList, ...flagged])],
      census: census.census,
      ...(mode === "classic" && census.characters.length > 0 ? { characters: census.characters } : {}),
      kjv: parts.kjv,
      ...(mode === "shakespeare" ? { shakespeare: parts.shakespeare } : {}),
    };
  });
}

function scheduleRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  return record && Array.isArray(record.schedule) ? record.schedule : [];
}

function practiceSeedMap(value: unknown): Record<string, string[]> {
  const record = asRecord(value);
  const seeds = record ? asRecord(record.practice_seed) : undefined;
  if (!seeds) return {};
  const out: Record<string, string[]> = {};
  for (const [key, ids] of Object.entries(seeds)) {
    if (Array.isArray(ids)) out[key] = ids.filter((id): id is string => typeof id === "string");
  }
  return out;
}

/** Concatenate puzzles and schedule rows. Shared census, KJV, and Shakespeare stay with the first batch that has them. */
export function mergeContentParts(batches: ContentParts[]): ContentParts {
  if (batches.length === 0) throw new Error("No content batches");
  const practiceSeed: Record<string, string[]> = {};
  for (const batch of batches) {
    for (const [slug, ids] of Object.entries(practiceSeedMap(batch.schedule))) {
      practiceSeed[slug] = [...new Set([...(practiceSeed[slug] ?? []), ...ids])];
    }
  }
  return {
    classic: batches.flatMap((batch) => puzzleArray(batch.classic)),
    quote: batches.flatMap((batch) => puzzleArray(batch.quote)),
    emoji: batches.flatMap((batch) => puzzleArray(batch.emoji)),
    verse: batches.flatMap((batch) => puzzleArray(batch.verse)),
    scriptureOrShakespeare: batches.flatMap((batch) => puzzleArray(batch.scriptureOrShakespeare)),
    schedule: { schedule: batches.flatMap((batch) => scheduleRows(batch.schedule)), practice_seed: practiceSeed },
    census: batches.find((batch) => censusArray(batch.census).length > 0)?.census ?? [],
    kjv: batches.find((batch) => batch.kjv !== undefined && batch.kjv !== null)?.kjv,
    shakespeare: batches.find((batch) => batch.shakespeare.length > 0)?.shakespeare ?? "",
  };
}

export async function decryptGameParts(files: Map<string, Uint8Array>, identity: string): Promise<ContentParts> {
  const openJson = async (name: string) =>
    JSON.parse(Buffer.from(await decryptGzipped(files.get(name) as Uint8Array, identity)).toString("utf8")) as unknown;
  return {
    classic: await openJson("classic.json.gz.age"),
    quote: await openJson("quote.json.gz.age"),
    emoji: await openJson("emoji.json.gz.age"),
    verse: await openJson("verse.json.gz.age"),
    scriptureOrShakespeare: await openJson("scripture-or-shakespeare.json.gz.age"),
    schedule: await openJson("schedule.json.gz.age"),
    census: [],
    kjv: undefined,
    shakespeare: "",
  };
}

export async function decryptParts(
  files: Map<string, Uint8Array>,
  identity: string,
): Promise<ContentParts> {
  const openJson = async (name: string) => JSON.parse(Buffer.from(await decryptGzipped(files.get(name) as Uint8Array, identity)).toString("utf8")) as unknown;
  return {
    classic: await openJson("classic.json.gz.age"),
    quote: await openJson("quote.json.gz.age"),
    emoji: await openJson("emoji.json.gz.age"),
    verse: await openJson("verse.json.gz.age"),
    scriptureOrShakespeare: await openJson("scripture-or-shakespeare.json.gz.age"),
    schedule: await openJson("schedule.json.gz.age"),
    census: await openJson("census.json.gz.age"),
    kjv: await openJson("kjv.json.gz.age"),
    shakespeare: Buffer.from(await decryptGzipped(files.get("pg100.txt.gz.age") as Uint8Array, identity)).toString("utf8"),
  };
}

export { MODE_FILE };
