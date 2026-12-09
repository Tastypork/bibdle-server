import { createHash, createHmac, hkdfSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { getDeployStore } from "@netlify/blobs";
import { portraitToken, readToken } from "./auth/tokens.ts";
import { decryptAge } from "./content/age.ts";
import { readTar } from "./content/tar.ts";
import { sql, withImportLock } from "./db.ts";
import { env } from "./env.ts";
import { ApiError } from "./errors.ts";
import { publicMode, type Mode } from "./modes.ts";
import { laDateString } from "./time.ts";
import type { GameView, PuzzlePayload } from "./game/types.ts";

const PORTRAIT_KDF_SALT = "bibdle-portrait-v1";
const PORTRAIT_KDF_INFO = "blob-key";
const PORTRAIT_ARCHIVE = "portraits.tar.age";
const MANIFEST_KEY = "bibdle-portrait-manifest";
const MAX_PORTRAIT_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;

export type PortraitStore = {
  get(key: string): Promise<Uint8Array | null>;
  metadata(key: string): Promise<Record<string, unknown> | null>;
  put(key: string, bytes: Uint8Array, metadata: Record<string, string>): Promise<void>;
};

let injected: PortraitStore | null | undefined;
let secretOverride: string | undefined;
let memoryCipherHash: string | undefined;
let netlifyStore: Promise<PortraitStore | null> | undefined;

export function usePortraitStore(store: PortraitStore | null | undefined): void {
  injected = store;
}

export function usePortraitSecret(secret: string | undefined): void {
  secretOverride = secret;
}

export function portraitSecret(): string | undefined {
  if (secretOverride) return secretOverride;
  return env("BIBDLE_PUZZLE_KEY");
}

/** HMAC-SHA256 of the character id, keyed by HKDF(secret). Not sha256(id). */
export function portraitBlobKey(characterId: string, secret: string): string {
  const derived = Buffer.from(hkdfSync("sha256", secret, PORTRAIT_KDF_SALT, PORTRAIT_KDF_INFO, 32));
  return createHmac("sha256", derived).update(characterId).digest("hex");
}

export function portraitCharacterId(name: string): string | undefined {
  const normalized = name.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const match = /^portraits\/([^/]+)\.webp$/.exec(normalized);
  if (!match) return undefined;
  const id = match[1];
  if (!id || id === "." || id === ".." || id.includes("\0")) return undefined;
  return id;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function metadataSha(metadata: Record<string, unknown> | null): string | undefined {
  const value = metadata?.sha256;
  return typeof value === "string" ? value : undefined;
}

function answerCharacterId(payload: PuzzlePayload): string | undefined {
  if (payload.kind === "classic" || payload.kind === "emoji") return payload.characterId;
  if (payload.kind === "quote") return payload.speakerId;
  return undefined;
}

function parsePayload(value: PuzzlePayload | string): PuzzlePayload {
  if (typeof value === "string") return JSON.parse(value) as PuzzlePayload;
  return value;
}

export function portraitsFromTar(bytes: Uint8Array): { id: string; bytes: Uint8Array }[] {
  let plain = bytes;
  if (plain.byteLength >= 2 && plain[0] === 0x1f && plain[1] === 0x8b) {
    try {
      plain = gunzipSync(plain);
    } catch {
      throw new Error("Portrait archive could not be read.");
    }
  }
  if (plain.byteLength > MAX_ARCHIVE_BYTES) throw new Error("Portrait archive is too large.");
  const seen = new Set<string>();
  const portraits: { id: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const entry of readTar(plain)) {
    const id = portraitCharacterId(entry.name);
    if (!id) continue;
    if (seen.has(id)) throw new Error("Portrait archive could not be read.");
    if (entry.bytes.byteLength > MAX_PORTRAIT_BYTES) throw new Error("Portrait archive is too large.");
    total += entry.bytes.byteLength;
    if (total > MAX_ARCHIVE_BYTES) throw new Error("Portrait archive is too large.");
    seen.add(id);
    portraits.push({ id, bytes: entry.bytes });
  }
  if (portraits.length === 0) throw new Error("Portrait archive could not be read.");
  return portraits;
}

export async function portraitsFromCiphertext(ciphertext: Uint8Array, identity: string): Promise<{ id: string; bytes: Uint8Array }[]> {
  try {
    return portraitsFromTar(await decryptAge(ciphertext, identity));
  } catch (error) {
    if (error instanceof Error && (error.message === "Portrait archive could not be read." || error.message === "Portrait archive is too large.")) {
      throw error;
    }
    throw new Error("Portrait archive could not be read.");
  }
}

export async function syncPortraits(
  entries: { id: string; bytes: Uint8Array }[],
  secret: string,
  store: PortraitStore,
): Promise<{ written: number; skipped: number }> {
  let written = 0;
  let skipped = 0;
  for (const entry of entries) {
    const key = portraitBlobKey(entry.id, secret);
    const hash = sha256(entry.bytes);
    const existing = await store.metadata(key);
    if (metadataSha(existing) === hash) {
      skipped += 1;
      continue;
    }
    if (existing) {
      const body = await store.get(key);
      if (body && sha256(body) === hash) {
        skipped += 1;
        continue;
      }
    }
    await store.put(key, entry.bytes, { sha256: hash });
    written += 1;
  }
  return { written, skipped };
}

async function stagedMatch(dataPath: string, metaPath: string, hash: string): Promise<boolean> {
  try {
    const meta = JSON.parse(await readFile(metaPath, "utf8")) as { sha256?: unknown };
    if (meta.sha256 !== hash) return false;
    const data = await readFile(dataPath);
    return sha256(data) === hash;
  } catch {
    return false;
  }
}

/**
 * Writes deploy-scoped blob files. Netlify uploads `.netlify/blobs/deploy` after the build,
 * into the deploy store in us-east-2. Reads use that same region.
 */
export async function stagePortraitBlobs(dir: string, options?: { destination?: string; secret?: string }): Promise<void> {
  const secret = options?.secret ?? env("BIBDLE_PUZZLE_KEY");
  if (!secret) return;
  const archivePath = path.join(dir, PORTRAIT_ARCHIVE);
  let cipher: Buffer;
  try {
    cipher = await readFile(archivePath);
  } catch {
    return;
  }
  const entries = await portraitsFromCiphertext(cipher, secret);
  const destination = options?.destination ?? path.resolve(".netlify/blobs/deploy");
  await mkdir(destination, { recursive: true });
  let written = 0;
  let skipped = 0;
  for (const entry of entries) {
    const key = portraitBlobKey(entry.id, secret);
    const hash = sha256(entry.bytes);
    const dataPath = path.join(destination, key);
    const metaPath = path.join(destination, `$${key}.json`);
    if (await stagedMatch(dataPath, metaPath, hash)) {
      skipped += 1;
      continue;
    }
    await writeFile(dataPath, entry.bytes);
    await writeFile(metaPath, JSON.stringify({ sha256: hash }));
    written += 1;
  }
  const cipherHash = sha256(cipher);
  await writeFile(path.join(destination, MANIFEST_KEY), cipherHash);
  await writeFile(path.join(destination, `$${MANIFEST_KEY}.json`), JSON.stringify({ sha256: cipherHash }));
  console.log(`Staged portrait blobs (${written} written, ${skipped} unchanged).`);
}

async function loadNetlifyStore(): Promise<PortraitStore | null> {
  try {
    const store = getDeployStore({ consistency: "strong", region: "us-east-2" });
    return {
      async get(key) {
        const data = (await store.get(key, { type: "arrayBuffer", consistency: "strong" })) as ArrayBuffer | null;
        return data ? new Uint8Array(data) : null;
      },
      async metadata(key) {
        const result = await store.getMetadata(key, { consistency: "strong" });
        if (!result) return null;
        return result.metadata;
      },
      async put(key, bytes, metadata) {
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        await store.set(key, copy as ArrayBuffer, { metadata });
      },
    };
  } catch {
    return null;
  }
}

export async function openPortraitStore(): Promise<PortraitStore | null> {
  if (injected !== undefined) return injected;
  if (!netlifyStore) netlifyStore = loadNetlifyStore();
  return netlifyStore;
}

export async function ensurePortraitBlobs(dir: string): Promise<void> {
  const secret = env("BIBDLE_PUZZLE_KEY");
  if (!secret) return;
  let cipher: Buffer;
  try {
    cipher = await readFile(path.join(dir, PORTRAIT_ARCHIVE));
  } catch {
    return;
  }
  const cipherHash = sha256(cipher);
  if (memoryCipherHash === cipherHash) return;
  const store = await openPortraitStore();
  if (!store) return;
  if (metadataSha(await store.metadata(MANIFEST_KEY)) === cipherHash) {
    memoryCipherHash = cipherHash;
    return;
  }
  await withImportLock(async () => {
    if (memoryCipherHash === cipherHash) return;
    if (metadataSha(await store.metadata(MANIFEST_KEY)) === cipherHash) {
      memoryCipherHash = cipherHash;
      return;
    }
    const entries = await portraitsFromCiphertext(cipher, secret);
    await syncPortraits(entries, secret, store);
    await store.put(MANIFEST_KEY, Buffer.from(cipherHash), { sha256: cipherHash });
    memoryCipherHash = cipherHash;
  });
}

function practicePortraitPath(slug: string, token: string): string {
  const url = new URL(`http://bibdle.local/api/practice/${slug}/portrait`);
  url.searchParams.set("practice_id", token);
  return `${url.pathname}${url.search}`;
}

function dailyPortraitPath(slug: string, guildId: string): string {
  return guildId ? `/api/game/${slug}/portrait?guild_id=${encodeURIComponent(guildId)}` : `/api/game/${slug}/portrait`;
}

export async function withPortrait(
  view: GameView,
  input: { mode: Mode; payload: PuzzlePayload; practicePuzzleId?: string; guildId?: string },
): Promise<GameView> {
  const reveal = view.reveal;
  if (view.status !== "finished" || !reveal) return view;
  const characterId = answerCharacterId(input.payload);
  if (!characterId) return view;
  const secret = portraitSecret();
  if (!secret) return view;
  const store = await openPortraitStore();
  if (!store) return view;
  try {
    const meta = await store.metadata(portraitBlobKey(characterId, secret));
    if (!meta) return view;
  } catch {
    return view;
  }
  const slug = publicMode(input.mode);
  const portrait_url = input.practicePuzzleId
    ? practicePortraitPath(slug, portraitToken(input.mode, input.practicePuzzleId))
    : dailyPortraitPath(slug, input.guildId ?? "");
  return { ...view, reveal: { ...reveal, portrait_url } };
}

function webpResponse(bytes: Uint8Array): Response {
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "content-type": "image/webp",
      "cache-control": "private, no-store",
    },
  });
}

async function imageFor(characterId: string | undefined): Promise<Response> {
  if (!characterId) throw new ApiError(404, "not_found", "Not found.");
  const secret = portraitSecret();
  const store = secret ? await openPortraitStore() : null;
  if (!secret || !store) throw new ApiError(404, "not_found", "Not found.");
  const bytes = await store.get(portraitBlobKey(characterId, secret));
  if (!bytes) throw new ApiError(404, "not_found", "Not found.");
  return webpResponse(bytes);
}

export async function dailyPortrait(playerId: string, guildId: string, mode: Mode): Promise<Response> {
  const today = laDateString(new Date());
  const puzzle = await sql().one(`SELECT 1 AS ok FROM puzzles WHERE mode = $1 AND day = $2`, [mode, today]);
  if (!puzzle) throw new ApiError(404, "not_found", "Not found.");
  const game = await sql().one<{ status: string; snapshot: PuzzlePayload | string }>(
    `SELECT status, snapshot FROM games WHERE player_id = $1 AND guild_id = $2 AND mode = $3 AND day = $4`,
    [playerId, guildId, mode, today],
  );
  if (!game || (game.status !== "solved" && game.status !== "missed")) {
    throw new ApiError(403, "not_finished", "Finish the game before opening its portrait.");
  }
  return imageFor(answerCharacterId(parsePayload(game.snapshot)));
}

export async function practicePortrait(mode: Mode, practiceId: string): Promise<Response> {
  if (!practiceId) throw new ApiError(404, "not_found", "Not found.");
  const grant = readToken(practiceId, "portrait");
  if (!grant || grant.mode !== mode) {
    const practice = readToken(practiceId, "practice");
    if (practice?.mode === mode) throw new ApiError(403, "not_finished", "Finish the game before opening its portrait.");
    throw new ApiError(404, "not_found", "Not found.");
  }
  const today = laDateString(new Date());
  const row = await sql().one<{
    mode: Mode;
    day: string | null;
    practice_seed: boolean;
    payload: PuzzlePayload | string;
  }>(`SELECT mode, day::text AS day, practice_seed, payload FROM puzzles WHERE id = $1`, [grant.puzzleId]);
  const eligible = row && row.mode === mode && (row.practice_seed || (row.day !== null && row.day < today));
  if (!row || !eligible) throw new ApiError(404, "not_found", "Not found.");
  return imageFor(answerCharacterId(parsePayload(row.payload)));
}
