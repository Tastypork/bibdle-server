import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, before, beforeEach, describe, it } from "node:test";
import { practiceToken, readToken } from "../src/auth/tokens.ts";
import { sql } from "../src/db.ts";
import { addDays, laDateString } from "../src/time.ts";
import { decryptAge, encryptAge, generateAgeIdentity } from "../src/content/age.ts";
import { handleRequest } from "../src/api/router.ts";
import {
  portraitBlobKey,
  portraitCharacterId,
  portraitsFromCiphertext,
  portraitsFromTar,
  stagePortraitBlobs,
  syncPortraits,
  usePortraitSecret,
  usePortraitStore,
  type PortraitStore,
} from "../src/portraits.ts";
import { ANSWER_ID, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

const exec = promisify(execFile);
const SECRET = "portrait-test-secret";
const OTHER_SECRET = "portrait-other-secret";
const FIXTURE = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const OTHER = Buffer.from("UklGRlIAAABXRUJQVlA4IEYAAAAwAgCdASoEAAQAAYcIhYAAAP/8/H///wAA", "base64");
const WRONG = ["nilo-1", "pim-1", "heb-1", "quo-1", "seedra-1", "poolia-1"] as const;

useDatabase();

let store: PortraitStore;

before(() => {
  usePortraitSecret(SECRET);
});

after(() => {
  usePortraitSecret(undefined);
  usePortraitStore(undefined);
});

beforeEach(() => {
  store = memoryStore();
  usePortraitStore(store);
});

describe("reveal portraits", () => {
  it("portrait blob key is deterministic, differs from sha256 of the id, and depends on the secret", () => {
    const id = "fixture-face";
    const key = portraitBlobKey(id, SECRET);
    assert.equal(key, portraitBlobKey(id, SECRET));
    assert.equal(key, portraitBlobKey(id, SECRET));
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.notEqual(key, createHash("sha256").update(id).digest("hex"));
    assert.notEqual(key, createHmac("sha256", SECRET).update(id).digest("hex"));
    assert.notEqual(key, portraitBlobKey(id, OTHER_SECRET));
    assert.notEqual(key, portraitBlobKey("fixture-other", SECRET));
    assert.equal(key.includes(id), false);
    assert.equal(portraitCharacterId(`portraits/${id}.webp`), id);
    assert.equal(portraitCharacterId("portraits/../secret.webp"), undefined);
    assert.equal(portraitCharacterId("portraits/nested/hidden.webp"), undefined);
    assert.equal(portraitCharacterId("other.webp"), undefined);
    assert.equal(portraitCharacterId("portraits/notes.txt"), undefined);
  });

  it("reads a generated ustar and pax fixture and ignores every other path", async () => {
    for (const format of ["ustar", "pax"] as const) {
      const archive = await makeTar(format, {
        "portraits/fixture-face.webp": FIXTURE,
        "portraits/fixture-other.webp": OTHER,
        "portraits/notes.txt": Buffer.from("not-an-image"),
        "portraits/nested/hidden.webp": FIXTURE,
        "other.webp": FIXTURE,
      });
      const entries = portraitsFromTar(archive);
      assert.deepEqual(entries.map((entry) => entry.id).sort(), ["fixture-face", "fixture-other"]);
      const face = entries.find((entry) => entry.id === "fixture-face");
      assert.ok(face);
      assert.equal(Buffer.compare(face.bytes, FIXTURE), 0);
    }
  });

  it("portrait import skips a blob whose content hash is unchanged", async () => {
    const { identity, recipient } = await generateAgeIdentity();
    const archive = await makeTar("ustar", { "portraits/fixture-face.webp": FIXTURE });
    const ciphertext = await encryptAge(archive, recipient);
    const entries = await portraitsFromCiphertext(ciphertext, identity);
    assert.deepEqual(entries.map((entry) => entry.id), ["fixture-face"]);
    const roundTrip = await decryptAge(ciphertext, identity);
    assert.equal(Buffer.compare(roundTrip, archive), 0);
    const local = memoryStore();
    const first = await syncPortraits(entries, SECRET, local);
    assert.deepEqual(first, { written: 1, skipped: 0 });
    const second = await syncPortraits(entries, SECRET, local);
    assert.deepEqual(second, { written: 0, skipped: 1 });
    const changed = [{ id: "fixture-face", bytes: OTHER }];
    const third = await syncPortraits(changed, SECRET, local);
    assert.deepEqual(third, { written: 1, skipped: 0 });
    const stored = await local.get(portraitBlobKey("fixture-face", SECRET));
    assert.ok(stored);
    assert.equal(Buffer.compare(stored, OTHER), 0);
  });

  it("staged portrait blob names are the derived key", async () => {
    const { identity, recipient } = await generateAgeIdentity();
    const root = await mkdtemp(path.join(tmpdir(), "bibdle-stage-"));
    const archive = await makeTar("pax", { "portraits/fixture-face.webp": FIXTURE });
    await writeFile(path.join(root, "portraits.tar.age"), await encryptAge(archive, recipient));
    const destination = path.join(root, "blobs");
    await stagePortraitBlobs(root, { destination, secret: identity });
    await stagePortraitBlobs(root, { destination, secret: identity });
    const names = await readdir(destination);
    assert.equal(names.some((name) => name.includes("fixture-face")), false);
    const key = portraitBlobKey("fixture-face", identity);
    assert.equal(names.includes(key), true);
    assert.equal(Buffer.compare(await readFile(path.join(destination, key)), FIXTURE), 0);
    const meta = JSON.parse(await readFile(path.join(destination, `$${key}.json`), "utf8")) as { sha256: string };
    assert.equal(meta.sha256, createHash("sha256").update(FIXTURE).digest("hex"));
    assert.equal(JSON.stringify(meta).includes("fixture-face"), false);
  });

  it("unfinished daily game portrait route returns 403 and no image bytes", async () => {
    await loadCorpus();
    await seed(ANSWER_ID);
    const { token } = await signIn();
    const missing = await fetchBytes("/api/game/classic/portrait");
    assert.equal(missing.status, 401);
    assert.equal(header(missing, "content-type")?.startsWith("application/json"), true);
    assertNoImage(missing.bytes);

    const early = await fetchBytes("/api/game/classic/portrait", token);
    assert.equal(early.status, 403);
    assert.equal(errorCode(early.bytes), "not_finished");
    assert.equal(header(early, "content-type")?.startsWith("image/"), false);
    assertNoImage(early.bytes);

    const guess = await play(token, "classic", 0, "nilo-1");
    assert.equal(guess.status, 200);
    const again = await fetchBytes("/api/game/classic/portrait", token);
    assert.equal(again.status, 403);
    assert.equal(errorCode(again.bytes), "not_finished");
    assertNoImage(again.bytes);
  });

  it("reveal before finish has no portrait key anywhere in the JSON", async () => {
    await loadCorpus();
    await seed(ANSWER_ID);
    const { token } = await signIn();
    const fresh = await api("GET", "/api/game/classic", { token });
    assert.equal(fresh.status, 200);
    assert.deepEqual(portraitKeys(fresh.json), []);
    const started = await play(token, "classic", 0, "nilo-1");
    assert.deepEqual(portraitKeys(started.json), []);
    const loaded = await api("GET", "/api/game/classic", { token });
    assert.deepEqual(portraitKeys(loaded.json), []);
    assert.equal(JSON.stringify(loaded.json).includes("portrait"), false);
  });

  it("reveal after finish includes portrait_url", async () => {
    await loadCorpus();
    await seed(ANSWER_ID);
    const { token } = await signIn();
    const solved = await play(token, "classic", 0, ANSWER_ID);
    const reveal = solved.json?.reveal as { portrait_url?: string; answer?: string };
    assert.equal(reveal.portrait_url, "/api/game/classic/portrait");
    assert.deepEqual(portraitKeys(solved.json), ["portrait_url"]);
    const again = await api("GET", "/api/game/classic", { token });
    assert.equal((again.json?.reveal as { portrait_url?: string }).portrait_url, "/api/game/classic/portrait");
  });

  it("finished daily game portrait route returns 200 image/webp with private no-store", async () => {
    await loadCorpus();
    await seed(ANSWER_ID);
    const { token } = await signIn();
    const solved = await play(token, "classic", 0, ANSWER_ID);
    const image = await fetchBytes(String((solved.json?.reveal as { portrait_url: string }).portrait_url), token);
    assert.equal(image.status, 200);
    assert.equal(header(image, "content-type"), "image/webp");
    assert.equal(header(image, "cache-control"), "private, no-store");
    assert.equal(header(image, "content-disposition"), null);
    assert.equal(Buffer.compare(image.bytes, FIXTURE), 0);
  });

  it("daily game that is out of guesses returns the portrait", async () => {
    await loadCorpus();
    await seed(ANSWER_ID);
    const { token } = await signIn();
    let last: Awaited<ReturnType<typeof play>> | undefined;
    for (const [index, guessId] of WRONG.entries()) {
      last = await play(token, "classic", index, guessId);
    }
    assert.equal(last?.json?.outcome, "missed");
    assert.equal((last?.json?.reveal as { portrait_url?: string }).portrait_url, "/api/game/classic/portrait");
    const image = await fetchBytes("/api/game/classic/portrait", token);
    assert.equal(image.status, 200);
    assert.equal(header(image, "content-type"), "image/webp");
    assert.equal(header(image, "cache-control"), "private, no-store");
    assert.equal(Buffer.compare(image.bytes, FIXTURE), 0);
  });

  it("unfinished practice portrait route returns 403 and no image bytes", async () => {
    await loadCorpus();
    for (const id of [ANSWER_ID, "nilo-1", "pim-1", "seedra-1", "poolia-1"]) await seed(id);
    const next = await api("POST", "/api/practice/classic/next", { body: { seen_ids: [] } });
    assert.equal(next.status, 200);
    const practiceId = String(next.json?.practice_id);
    const early = await fetchBytes(`/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceId)}`);
    assert.equal(early.status, 403);
    assert.equal(errorCode(early.bytes), "not_finished");
    assert.equal(header(early, "content-type")?.startsWith("image/"), false);
    assertNoImage(early.bytes);
    const wrong = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceId, entries: [], guess: "quo-1" },
    });
    assert.equal(wrong.status, 200);
    assert.deepEqual(portraitKeys(wrong.json), []);
    const still = await fetchBytes(`/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceId)}`);
    assert.equal(still.status, 403);
    assertNoImage(still.bytes);
  });

  it("unfinished portrait route is identical for portrait and non-portrait answers", async () => {
    const { today } = await loadCorpus();
    await seed("seedra-1");
    await seed(ANSWER_ID);
    const yesterday = addDays(today, -1);
    const withPortrait = await fetchBytes(
      `/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceToken("classic", "seed-classic"))}`,
    );
    const withoutPortrait = await fetchBytes(
      `/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceToken("classic", `classic-${yesterday}`))}`,
    );
    assert.equal(withPortrait.status, 403);
    assert.equal(withoutPortrait.status, withPortrait.status);
    assert.equal(header(withoutPortrait, "content-type"), header(withPortrait, "content-type"));
    assert.equal(Buffer.compare(withoutPortrait.bytes, withPortrait.bytes), 0);

    const { token } = await signIn();
    const dailyWithPortrait = await fetchBytes("/api/game/classic/portrait", token);
    await sql().all(
      `UPDATE puzzles SET payload = jsonb_set(payload, '{characterId}', to_jsonb($2::text))
       WHERE mode = 'classic' AND day = $1::date`,
      [today, "nilo-1"],
    );
    const dailyWithoutPortrait = await fetchBytes("/api/game/classic/portrait", token);
    assert.equal(dailyWithPortrait.status, 403);
    assert.equal(dailyWithoutPortrait.status, dailyWithPortrait.status);
    assert.equal(header(dailyWithoutPortrait, "content-type"), header(dailyWithPortrait, "content-type"));
    assert.equal(Buffer.compare(dailyWithoutPortrait.bytes, dailyWithPortrait.bytes), 0);
  });

  it("finished practice portrait route returns 200 image/webp with private no-store", async () => {
    await loadCorpus();
    await seed("seedra-1");
    const practiceId = practiceToken("classic", "seed-classic");
    const blocked = await fetchBytes(`/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceId)}`);
    assert.equal(blocked.status, 403);
    assertNoImage(blocked.bytes);
    const solved = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: practiceId, entries: [], guess: "seedra-1" },
    });
    assert.equal(solved.status, 200, solved.text);
    const portraitUrl = (solved.json?.reveal as { portrait_url?: string }).portrait_url ?? "";
    assert.match(portraitUrl, /^\/api\/practice\/classic\/portrait\?practice_id=/);
    assert.equal(portraitUrl.includes("seedra"), false);
    assert.equal(portraitUrl.includes("fixture"), false);
    const grant = new URL(portraitUrl, "http://bibdle.test").searchParams.get("practice_id") ?? "";
    assert.equal(readToken(grant, "portrait")?.puzzleId, "seed-classic");
    assert.equal(readToken(practiceId, "portrait"), undefined);
    const image = await fetchBytes(portraitUrl);
    assert.equal(image.status, 200);
    assert.equal(header(image, "content-type"), "image/webp");
    assert.equal(header(image, "cache-control"), "private, no-store");
    assert.equal(Buffer.compare(image.bytes, FIXTURE), 0);
    const replay = await fetchBytes(`/api/practice/classic/portrait?practice_id=${encodeURIComponent(practiceId)}`);
    assert.equal(replay.status, 403);
    assertNoImage(replay.bytes);
  });

  it("a character without a portrait omits portrait_url and the route returns 404", async () => {
    await loadCorpus();
    const { token } = await signIn();
    const solved = await play(token, "classic", 0, ANSWER_ID);
    assert.equal(solved.json?.status, "finished");
    const reveal = solved.json?.reveal as { portrait_url?: string } | undefined;
    assert.equal(reveal?.portrait_url, undefined);
    assert.deepEqual(portraitKeys(solved.json), []);
    const image = await fetchBytes("/api/game/classic/portrait", token);
    assert.equal(image.status, 404);
    assert.equal(errorCode(image.bytes), "not_found");
    assert.equal(header(image, "content-type")?.startsWith("image/"), false);
    assertNoImage(image.bytes);
  });

  it("finished quote and emoji reveals include portrait_url and verse does not", async () => {
    await loadCorpus();
    const today = laDateString(new Date());
    const quotePuzzle = await sql().one<{ payload: { speakerId?: string } | string }>(
      `SELECT payload FROM puzzles WHERE mode = 'quote' AND day = $1`,
      [today],
    );
    const emojiPuzzle = await sql().one<{ payload: { characterId?: string } | string }>(
      `SELECT payload FROM puzzles WHERE mode = 'emoji' AND day = $1`,
      [today],
    );
    const quotePayload = typeof quotePuzzle?.payload === "string" ? JSON.parse(quotePuzzle.payload) : quotePuzzle?.payload;
    const emojiPayload = typeof emojiPuzzle?.payload === "string" ? JSON.parse(emojiPuzzle.payload) : emojiPuzzle?.payload;
    const quoteId = quotePayload?.speakerId;
    const emojiId = emojiPayload?.characterId;
    if (!quoteId || !emojiId) throw new Error("today is missing a character answer");
    await seed(quoteId);
    await seed(emojiId);
    const { token } = await signIn();
    const quote = await play(token, "quote", 0, quoteId);
    assert.equal((quote.json?.reveal as { portrait_url?: string }).portrait_url, "/api/game/quote/portrait");
    const quoteImage = await fetchBytes("/api/game/quote/portrait", token);
    assert.equal(quoteImage.status, 200);
    assert.equal(header(quoteImage, "content-type"), "image/webp");
    assert.equal(header(quoteImage, "cache-control"), "private, no-store");
    const emoji = await play(token, "emoji", 0, emojiId);
    assert.equal((emoji.json?.reveal as { portrait_url?: string }).portrait_url, "/api/game/emoji/portrait");
    const verse = await play(token, "verse", 0, "genesis");
    assert.equal(verse.json?.status, "finished");
    assert.deepEqual(portraitKeys(verse.json), []);
    const verseImage = await fetchBytes("/api/game/verse/portrait", token);
    assert.equal(verseImage.status, 404);
    assert.equal(errorCode(verseImage.bytes), "not_found");
    assertNoImage(verseImage.bytes);
    const first = await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token,
      body: { index: 0, answer: "scripture" },
    });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(portraitKeys(first.json), []);
    const second = await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token,
      body: { index: 1, answer: "scripture" },
    });
    assert.equal(second.status, 200, second.text);
    const third = await api("POST", "/api/game/scripture-or-shakespeare/guess", {
      token,
      body: { index: 2, answer: "shakespeare" },
    });
    assert.equal(third.status, 200, third.text);
    assert.equal(third.json?.status, "finished");
    assert.deepEqual(portraitKeys(third.json), []);
    const passage = await fetchBytes("/api/game/scripture-or-shakespeare/portrait", token);
    assert.equal(passage.status, 404);
    assertNoImage(passage.bytes);
  });
});

function memoryStore(): PortraitStore {
  const records = new Map<string, { bytes: Uint8Array; metadata: Record<string, string> }>();
  return {
    async get(key) {
      const row = records.get(key);
      return row ? Uint8Array.from(row.bytes) : null;
    },
    async metadata(key) {
      const row = records.get(key);
      return row ? { ...row.metadata } : null;
    },
    async put(key, bytes, metadata) {
      records.set(key, { bytes: Uint8Array.from(bytes), metadata: { ...metadata } });
    },
  };
}

async function seed(id: string, bytes: Buffer = FIXTURE): Promise<void> {
  await store.put(portraitBlobKey(id, SECRET), bytes, {
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}

async function play(token: string, game: string, index: number, guessId: string) {
  const response = await api("POST", `/api/game/${game}/guess`, { token, body: { index, guess_id: guessId } });
  assert.equal(response.status, 200, response.text);
  return response;
}

async function fetchBytes(pathname: string, token?: string) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await handleRequest(new Request(new URL(pathname, "http://bibdle.test"), { method: "GET", headers }));
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers };
}

function header(response: { headers: Headers }, name: string): string | null {
  return response.headers.get(name);
}

function errorCode(bytes: Buffer): string {
  const body = JSON.parse(bytes.toString("utf8")) as { error?: { code?: string } };
  return body.error?.code ?? "";
}

function assertNoImage(bytes: Buffer): void {
  assert.equal(bytes.includes(FIXTURE), false);
  assert.equal(bytes.includes(OTHER), false);
  assert.equal(bytes.toString("utf8").includes("RIFF"), false);
  assert.equal(bytes.toString("utf8").includes("WEBP"), false);
}

function portraitKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => portraitKeys(item));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = /portrait/i.test(key) ? [key] : [];
    return [...here, ...portraitKeys(child)];
  });
}

async function makeTar(format: "ustar" | "pax", files: Record<string, Buffer>): Promise<Buffer> {
  const root = await mkdtemp(path.join(tmpdir(), "bibdle-tar-"));
  for (const [name, bytes] of Object.entries(files)) {
    const full = path.join(root, name);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, bytes);
  }
  const archive = path.join(root, "out.tar");
  const tops = [...new Set(Object.keys(files).map((name) => name.split("/")[0] ?? name))];
  await exec("tar", ["--format", format, "-C", root, "-cf", archive, ...tops]);
  return readFile(archive);
}
