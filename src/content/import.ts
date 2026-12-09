import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chunks, sql, tx, withImportLock, type Sql } from "../db.ts";
import { env } from "../env.ts";
import { ContentError } from "../errors.ts";
import { CONTENT_CIPHERTEXT, GAME_CIPHERTEXT, decryptGameParts, decryptGzipped, decryptParts, mergeContentParts, modeFilesFromParts, type ContentParts } from "./layout.ts";
import { applyTriviaBundle, assignDisplayName, TRIVIA_CIPHERTEXT } from "./trivia.ts";
import type { ImportedCharacter, ImportedPuzzle, ModeFile, ValidatedContent } from "./validate.ts";
import { validateContent } from "./validate.ts";
import { ensurePortraitBlobs } from "../portraits.ts";
import { DAY_ONE, laDateString, puzzleNumberForDay } from "../time.ts";

export function contentDirectory(): string {
  return env("BIBDLE_CONTENT_DIR") ?? path.resolve("content");
}

export function scheduleMinDays(): number {
  const raw = env("BIBDLE_SCHEDULE_MIN_DAYS");
  if (raw === undefined) return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error("BIBDLE_SCHEDULE_MIN_DAYS must be a non-negative integer");
  }
  return value;
}

export async function listCiphertext(dir: string): Promise<string[]> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith(".gz.age")).sort();
}

export async function ciphertextHash(dir: string, files: string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update(await readFile(path.join(dir, file)));
  }
  return hash.digest("hex");
}

/** Root batch first, then content/<name>/ directories that hold a full game batch. */
export async function contentBatches(root: string): Promise<string[]> {
  let entries: { name: string; isDirectory: () => boolean }[] = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [root];
  }
  const extras: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const present = new Set(await listCiphertext(dir));
    if (GAME_CIPHERTEXT.every((name) => present.has(name))) extras.push(dir);
  }
  return [root, ...extras];
}

export async function contentTreeHash(root: string): Promise<string> {
  const hash = createHash("sha256");
  for (const batch of await contentBatches(root)) {
    for (const name of await listCiphertext(batch)) {
      hash.update(path.relative(root, path.join(batch, name)).split(path.sep).join("/"));
      hash.update(await readFile(path.join(batch, name)));
    }
  }
  return hash.digest("hex");
}

/**
 * Bump the leading revision when import must rewrite rows even though the
 * ciphertext did not change. DAY_ONE is part of the value, so an anchor change
 * is a new key on its own.
 */
export const IMPORT_REVISION = `1:${DAY_ONE}`;

/** Import key: ciphertext tree hash plus the code revision. Not plaintext. */
export function contentImportKey(treeHash: string, revision = IMPORT_REVISION): string {
  return createHash("sha256").update(revision).update("\0").update(treeHash).digest("hex");
}

export async function contentImportHash(root: string, revision = IMPORT_REVISION): Promise<string> {
  return contentImportKey(await contentTreeHash(root), revision);
}

async function ageNames(dir: string): Promise<string[]> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith(".age")).sort();
}

/**
 * SHA-256 of each ciphertext file the deploy reads, keyed by the repo-relative
 * path. The digest is of the file bytes only, never of decrypted plaintext.
 */
export async function contentFileDigests(root = contentDirectory()): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const batch of await contentBatches(root)) {
    const relativeBatch = path.relative(root, batch).split(path.sep).join("/");
    const prefix = relativeBatch && relativeBatch !== "." ? `content/${relativeBatch}` : "content";
    for (const name of await ageNames(batch)) {
      const bytes = await readFile(path.join(batch, name));
      digests[`${prefix}/${name}`] = createHash("sha256").update(bytes).digest("hex");
    }
  }
  return digests;
}

async function insertCharacters(db: Sql, characters: ImportedCharacter[]): Promise<void> {
  for (const chunk of chunks(characters, 100)) {
    const params: unknown[] = [];
    const values = chunk.map((character, index) => {
      const base = index * 10;
      params.push(
        character.id,
        character.name,
        JSON.stringify(character.aliases),
        character.sameNameLabel,
        character.testament,
        character.firstBook,
        character.roles ? JSON.stringify(character.roles) : null,
        character.tribe,
        character.era,
        character.gender,
      );
      const slots = Array.from({ length: 10 }, (_, slot) => `$${base + slot + 1}`);
      slots[2] += "::jsonb";
      slots[6] += "::jsonb";
      return `(${slots.join(", ")})`;
    });
    await db.all(
      `INSERT INTO characters (
         id, name, aliases, same_name_label, testament, first_book, roles, tribe_or_nation, era, gender
       ) VALUES ${values.join(", ")}
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         aliases = EXCLUDED.aliases,
         same_name_label = EXCLUDED.same_name_label,
         testament = EXCLUDED.testament,
         first_book = EXCLUDED.first_book,
         roles = EXCLUDED.roles,
         tribe_or_nation = EXCLUDED.tribe_or_nation,
         era = EXCLUDED.era,
         gender = EXCLUDED.gender`,
      params,
    );
  }
}

async function insertPuzzles(db: Sql, puzzles: ImportedPuzzle[]): Promise<void> {
  for (const chunk of chunks(puzzles, 100)) {
    const params: unknown[] = [];
    const values = chunk.map((puzzle, index) => {
      const base = index * 7;
      params.push(
        puzzle.id,
        puzzle.mode,
        puzzle.day,
        puzzle.practiceSeed,
        puzzle.day === null ? null : puzzleNumberForDay(puzzle.day),
        puzzle.lockedAt,
        JSON.stringify(puzzle.payload),
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::jsonb)`;
    });
    await db.all(
      `INSERT INTO puzzles (id, mode, day, practice_seed, puzzle_number, locked_at, payload)
       VALUES ${values.join(", ")}
       ON CONFLICT (id) DO UPDATE SET
         mode = EXCLUDED.mode,
         day = EXCLUDED.day,
         practice_seed = EXCLUDED.practice_seed,
         puzzle_number = EXCLUDED.puzzle_number,
         locked_at = EXCLUDED.locked_at,
         payload = EXCLUDED.payload`,
      params,
    );
  }
}

export async function upsertContent(content: ValidatedContent, hash?: string): Promise<void> {
  const modes = [...new Set(content.puzzles.map((puzzle) => puzzle.mode))];
  await tx(async (db) => {
    await insertCharacters(db, content.characters);
    if (modes.length > 0) {
      await db.all(`UPDATE puzzles SET day = NULL WHERE mode = ANY($1::text[])`, [modes]);
    }
    await insertPuzzles(db, content.puzzles);
    if (hash) {
      await db.all(`INSERT INTO content_imports (content_hash) VALUES ($1) ON CONFLICT DO NOTHING`, [hash]);
    }
  });
}

export async function importPlaintext(
  files: ModeFile[],
  options?: { today?: string; minDays?: number; hash?: string; requirePool?: boolean },
): Promise<string[]> {
  const today = options?.today ?? laDateString(new Date());
  const content = validateContent(files, {
    today,
    minDays: options?.minDays ?? scheduleMinDays(),
    requirePool: options?.requirePool ?? false,
  });
  for (const warning of content.warnings) console.warn(warning);
  await upsertContent(content, options?.hash);
  return content.warnings;
}

export async function decryptDirectory(dir: string, identity: string): Promise<ModeFile[]> {
  const present = new Set(await listCiphertext(dir));
  const missing = CONTENT_CIPHERTEXT.filter((name) => !present.has(name));
  if (missing.length > 0) throw new Error(`Missing ciphertext: ${missing.join(", ")}`);
  const files = new Map<string, Uint8Array>();
  for (const name of CONTENT_CIPHERTEXT) {
    files.set(name, new Uint8Array(await readFile(path.join(dir, name))));
  }
  return modeFilesFromParts(await decryptParts(files, identity));
}

async function readCiphertext(dir: string, names: readonly string[]): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const name of names) files.set(name, new Uint8Array(await readFile(path.join(dir, name))));
  return files;
}

export async function importDirectory(dir: string, options?: { hash?: string; requirePool?: boolean }): Promise<string[]> {
  const identity = env("BIBDLE_PUZZLE_KEY");
  if (!identity) throw new Error("Missing environment variable BIBDLE_PUZZLE_KEY");
  const batches = await contentBatches(dir);
  const parts: ContentParts[] = [];
  for (const [index, batch] of batches.entries()) {
    if (index === 0) {
      const present = new Set(await listCiphertext(batch));
      const missing = CONTENT_CIPHERTEXT.filter((name) => !present.has(name));
      if (missing.length > 0) throw new Error(`Missing ciphertext: ${missing.join(", ")}`);
      parts.push(await decryptParts(await readCiphertext(batch, CONTENT_CIPHERTEXT), identity));
    } else {
      const present = new Set(await listCiphertext(batch));
      const missing = GAME_CIPHERTEXT.filter((name) => !present.has(name));
      if (missing.length > 0) throw new Error(`Missing ciphertext: ${missing.join(", ")}`);
      parts.push(await decryptGameParts(await readCiphertext(batch, GAME_CIPHERTEXT), identity));
    }
  }
  const merged = mergeContentParts(parts);
  const triviaProblems = await attachTrivia(dir, merged, identity);
  if (triviaProblems.length > 0) throw new ContentError(triviaProblems);
  return importPlaintext(modeFilesFromParts(merged), {
    hash: options?.hash,
    requirePool: options?.requirePool ?? true,
  });
}

async function attachTrivia(dir: string, parts: ContentParts, identity: string): Promise<string[]> {
  const file = path.join(dir, TRIVIA_CIPHERTEXT);
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    const plain = await decryptGzipped(new Uint8Array(bytes), identity);
    parsed = JSON.parse(Buffer.from(plain).toString("utf8"));
  } catch {
    return ["trivia ciphertext could not be read"];
  }
  const applied = applyTriviaBundle(parts.classic, parsed);
  assignDisplayName(parts.classic, "character_id", applied.displayNames);
  assignDisplayName(parts.quote, "speaker_id", applied.displayNames);
  return applied.problems;
}

let memoryHash: string | undefined;
let missingKeyLogged = false;
let portraitErrorLogged = false;

/** Decrypt and upsert when this deploy's import key is not in the database yet. */
export async function ensureImported(): Promise<void> {
  const dir = contentDirectory();
  const files = await listCiphertext(dir);
  const identity = env("BIBDLE_PUZZLE_KEY");
  if (!identity) {
    if (!missingKeyLogged) {
      missingKeyLogged = true;
      console.log("BIBDLE_PUZZLE_KEY is not set; skipping puzzle import. /api/health reports that variable as unset.");
    }
    return;
  }
  if (files.length > 0) {
    const hash = await contentImportHash(dir);
    if (memoryHash !== hash) {
      await withImportLock(async () => {
        if (memoryHash === hash) return;
        const existing = await sql().one(`SELECT 1 AS ok FROM content_imports WHERE content_hash = $1`, [hash]);
        if (!existing) await importDirectory(dir, { hash });
        memoryHash = hash;
      });
    }
  }
  try {
    await ensurePortraitBlobs(dir);
  } catch {
    if (!portraitErrorLogged) {
      portraitErrorLogged = true;
      console.error("portrait import failed");
    }
  }
}

export function missingRelation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: string }).code === "42P01";
}
