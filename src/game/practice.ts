import { ApiError } from "../errors.ts";
import { sql } from "../db.ts";
import { practiceToken, readToken } from "../auth/tokens.ts";
import { maxGuesses, type Mode } from "../modes.ts";
import { laDateString } from "../time.ts";
import { applyGuess, presentGame } from "./engine.ts";
import { withPortrait } from "../portraits.ts";
import { asPayload } from "./service.ts";
import type { Entry, PuzzlePayload } from "./types.ts";

type PracticeRow = {
  id: string;
  mode: Mode;
  day: string | null;
  practice_seed: boolean;
  payload: PuzzlePayload | string;
};

function normalizeGuess(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") {
    const record = value as { guess_id?: unknown; answer?: unknown; guess?: unknown };
    const guess = record.guess_id ?? record.answer ?? record.guess;
    if (typeof guess === "string") return guess.trim();
  }
  return "";
}

async function traits(ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await sql().all<{
    id: string;
    testament: string | null;
    first_book: string | null;
    roles: string[] | null;
    tribe_or_nation: string | null;
    era: string | null;
    gender: string | null;
  }>(
    `SELECT id, testament, first_book, roles, tribe_or_nation, era, gender
     FROM characters WHERE id = ANY($1::text[])`,
    [unique],
  );
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        testament: row.testament,
        firstBook: row.first_book,
        roles: row.roles,
        tribe: row.tribe_or_nation,
        era: row.era,
        gender: row.gender,
      },
    ]),
  );
}

export async function eligibleIds(mode: Mode, today: string): Promise<Array<{ id: string; day: string | null; practice_seed: boolean }>> {
  return sql().all(
    `SELECT id, day::text AS day, practice_seed
     FROM puzzles
     WHERE mode = $1
       AND (practice_seed = true OR (day IS NOT NULL AND day < $2::date))`,
    [mode, today],
  );
}

export async function nextPractice(mode: Mode, seen: string[], now = new Date()) {
  if (seen.length > 500) throw new ApiError(400, "invalid_guess", "seen_ids accepts at most 500 ids.");
  const today = laDateString(now);
  const params: unknown[] = [mode, today];
  let filter = "";
  if (seen.length > 0) {
    params.push(seen);
    filter = `AND id <> ALL($${params.length}::text[])`;
  }
  let row = await sql().one<PracticeRow>(
    `SELECT id, mode, day::text AS day, practice_seed, payload
     FROM puzzles
     WHERE mode = $1
       AND (practice_seed = true OR (day IS NOT NULL AND day < $2::date))
       ${filter}
     ORDER BY random()
     LIMIT 1`,
    params,
  );
  if (!row && seen.length > 0) {
    row = await sql().one<PracticeRow>(
      `SELECT id, mode, day::text AS day, practice_seed, payload
       FROM puzzles
       WHERE mode = $1 AND (practice_seed = true OR (day IS NOT NULL AND day < $2::date))
       ORDER BY random() LIMIT 1`,
      [mode, today],
    );
  }
  if (!row) throw new ApiError(404, "not_found", "No practice puzzle is available.");
  const payload = asPayload(row.payload);
  return {
    practice_id: practiceToken(mode, row.id),
    prompt: presentGame({ mode, payload, entries: [], puzzleNumber: null }).prompt,
    max_guesses: maxGuesses(mode),
  };
}

export async function practiceGuess(mode: Mode, practiceId: string, prior: unknown[], guess: unknown, now = new Date()) {
  const claims = readToken(practiceId, "practice");
  if (!claims || claims.mode !== mode) throw new ApiError(404, "not_found", "That practice puzzle is not available.");
  const today = laDateString(now);
  const row = await sql().one<PracticeRow>(
    `SELECT id, mode, day::text AS day, practice_seed, payload FROM puzzles WHERE id = $1`,
    [claims.puzzleId],
  );
  const eligible = row && row.mode === mode && (row.practice_seed || (row.day !== null && row.day < today));
  if (!row || !eligible) throw new ApiError(404, "not_found", "That practice puzzle is not available.");
  const payload = asPayload(row.payload);
  const guesses = prior.map(normalizeGuess);
  const next = normalizeGuess(guess);
  const characters = await traits([...guesses, next]);
  const entries: Entry[] = [];
  for (const item of guesses) {
    const applied = applyGuess(payload, entries, item, characters);
    if (!applied.ok) throw new ApiError(applied.code === "game_finished" ? 409 : 400, applied.code, applied.message);
    entries.push(applied.entry);
    if (applied.finished) throw new ApiError(409, "game_finished", "This game is already finished.");
  }
  const applied = applyGuess(payload, entries, next, characters);
  if (!applied.ok) throw new ApiError(applied.code === "game_finished" ? 409 : 400, applied.code, applied.message);
  entries.push(applied.entry);
  const view = await withPortrait(presentGame({ mode, payload, entries, puzzleNumber: null }), {
    mode,
    payload,
    practicePuzzleId: row.id,
  });
  return {
    entries: view.entries,
    hints_unlocked: view.hints_unlocked,
    status: view.status,
    prompt: view.prompt,
    box: view.box ?? null,
    max_guesses: view.max_guesses,
    ...(view.result ? { result: view.result } : {}),
    ...(view.reveal ? { reveal: view.reveal } : {}),
  };
}
