import { ApiError } from "../errors.ts";
import { isUniqueViolation, sql, tx, type Sql } from "../db.ts";
import { maxGuesses, publicMode, MODE_ORDER, type Mode } from "../modes.ts";
import { laDateString, nextLaMidnightUtc } from "../time.ts";
import { applyGuess, presentGame } from "./engine.ts";
import { withPortrait } from "../portraits.ts";
import { scoreGame } from "./scoring.ts";
import { dailyStreak, gameStreak, perfectStreak, solveStreak, type FinishedDay, type PuzzleDay } from "./streaks.ts";
import type { Entry, Feedback, GameView, PuzzlePayload, StreakView, TraitCharacter } from "./types.ts";

type GameRow = {
  id: string;
  player_id: string;
  mode: Mode;
  day: string;
  puzzle_id: string;
  puzzle_number: number | null;
  status: "open" | "solved" | "missed";
  box: string | null;
  snapshot: PuzzlePayload | string;
  closed_by_reset: boolean;
};

type PuzzleRow = {
  id: string;
  puzzle_number: number | null;
  payload: PuzzlePayload | string;
};

type CharacterRow = {
  id: string;
  testament: string | null;
  first_book: string | null;
  roles: string[] | null;
  tribe_or_nation: string | null;
  era: string | null;
  gender: string | null;
};

export function asPayload(value: unknown): PuzzlePayload {
  if (typeof value === "string") return JSON.parse(value) as PuzzlePayload;
  return value as PuzzlePayload;
}

function asFeedback(value: unknown): Feedback {
  if (typeof value === "string") return JSON.parse(value) as Feedback;
  return value as Feedback;
}

function toTrait(row: CharacterRow): TraitCharacter {
  return {
    id: row.id,
    testament: row.testament,
    firstBook: row.first_book,
    roles: row.roles,
    tribe: row.tribe_or_nation,
    era: row.era,
    gender: row.gender,
  };
}

async function traitsFor(db: Sql, ids: string[]): Promise<Map<string, TraitCharacter>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await db.all<CharacterRow>(
    `SELECT id, testament, first_book, roles, tribe_or_nation, era, gender
     FROM characters WHERE id = ANY($1::text[])`,
    [unique],
  );
  return new Map(rows.map((row) => [row.id, toTrait(row)]));
}

async function streakFor(db: Sql, playerId: string, mode: Mode, today: string): Promise<StreakView> {
  const games = await db.all<FinishedDay>(
    `SELECT day::text AS day, mode, status, box
     FROM games WHERE player_id = $1 AND status IN ('solved', 'missed')`,
    [playerId],
  );
  const puzzles = await db.all<PuzzleDay>(`SELECT day::text AS day, mode FROM puzzles WHERE day IS NOT NULL`);
  return {
    game: gameStreak(games, puzzles, mode, today),
    solve: solveStreak(games, puzzles, mode, today),
    perfect: perfectStreak(games, puzzles, mode, today),
    daily: dailyStreak(games, today),
  };
}

async function viewFor(db: Sql, game: GameRow, entries: Entry[], today: string, playerId: string): Promise<GameView> {
  const payload = asPayload(game.snapshot);
  const view = presentGame({
    mode: game.mode,
    payload,
    entries,
    puzzleNumber: game.puzzle_number,
    closedByReset: game.closed_by_reset,
  });
  if (view.status === "finished") view.streak = await streakFor(db, playerId, game.mode, today);
  return withPortrait(view, { mode: game.mode, payload });
}

export async function dayState(playerId: string, now = new Date()) {
  const today = laDateString(now);
  const puzzles = await sql().all<{ mode: Mode; puzzle_number: number | null }>(
    `SELECT mode, puzzle_number FROM puzzles WHERE day = $1`,
    [today],
  );
  const games = await sql().all<{ mode: Mode; status: string; box: string | null; guesses_used: number }>(
    `SELECT g.mode, g.status, g.box,
            (SELECT count(*)::int FROM guesses q WHERE q.game_id = g.id) AS guesses_used
     FROM games g WHERE g.player_id = $1 AND g.day = $2`,
    [playerId, today],
  );
  const help = await sql().one<{ help_seen_at: Date | null }>(`SELECT help_seen_at FROM players WHERE id = $1`, [playerId]);
  const byMode = new Map(games.map((game) => [game.mode, game]));
  const available = new Set(puzzles.map((puzzle) => puzzle.mode));
  const result: Record<string, { status: string; guesses_used?: number; box?: string; available: boolean }> = {};
  for (const mode of MODE_ORDER) {
    const game = byMode.get(mode);
    const slug = publicMode(mode);
    if (!game) {
      result[slug] = { status: "not_started", available: available.has(mode) };
      continue;
    }
    const finished = game.status === "solved" || game.status === "missed";
    result[slug] = {
      status: finished ? "finished" : "in_progress",
      guesses_used: game.guesses_used,
      available: available.has(mode),
      ...(finished && game.box ? { box: game.box } : {}),
    };
  }
  return {
    puzzle_number: puzzles.find((puzzle) => puzzle.puzzle_number !== null)?.puzzle_number ?? null,
    date_pt: today,
    next_reset_at: nextLaMidnightUtc(now).toISOString(),
    games: result,
    help_seen_at: help?.help_seen_at ? help.help_seen_at.toISOString() : null,
  };
}

export async function getGame(playerId: string, mode: Mode, now = new Date()): Promise<GameView> {
  const today = laDateString(now);
  const puzzle = await sql().one<PuzzleRow>(
    `SELECT id, puzzle_number, payload FROM puzzles WHERE mode = $1 AND day = $2`,
    [mode, today],
  );
  if (!puzzle) throw new ApiError(404, "not_found", "No puzzle today.");
  const game = await sql().one<GameRow>(
    `SELECT id, player_id, mode, day::text AS day, puzzle_id, puzzle_number, status, box, snapshot, closed_by_reset
     FROM games WHERE player_id = $1 AND mode = $2 AND day = $3`,
    [playerId, mode, today],
  );
  if (!game) {
    return presentGame({
      mode,
      payload: asPayload(puzzle.payload),
      entries: [],
      puzzleNumber: puzzle.puzzle_number,
    });
  }
  const rows = await sql().all<{ index: number; guess: string; feedback: Feedback }>(
    `SELECT index, guess, feedback FROM guesses WHERE game_id = $1 ORDER BY index`,
    [game.id],
  );
  const entries = rows.map((row) => ({ index: row.index, guess: row.guess, feedback: asFeedback(row.feedback) }));
  return viewFor(sql(), game, entries, today, playerId);
}

export type GuessInput = {
  playerId: string;
  mode: Mode;
  index: number;
  guess: string;
  now?: Date;
};

function sameGuess(mode: Mode, stored: string, incoming: string): boolean {
  return mode === "shakespeare" ? stored.toLowerCase() === incoming.toLowerCase() : stored === incoming;
}

export type SubmittedGuess = {
  view: GameView;
  /** True on the guess that opens a game, and on the guess that finishes it. */
  refreshLive: boolean;
};

async function submitted(
  db: Sql,
  game: GameRow,
  entries: Entry[],
  today: string,
  playerId: string,
  refreshLive: boolean,
): Promise<SubmittedGuess> {
  return { view: await viewFor(db, game, entries, today, playerId), refreshLive };
}

async function submitOnce(input: GuessInput): Promise<SubmittedGuess> {
  const now = input.now ?? new Date();
  const today = laDateString(now);
  const puzzle = await sql().one<PuzzleRow>(
    `SELECT id, puzzle_number, payload FROM puzzles WHERE mode = $1 AND day = $2`,
    [input.mode, today],
  );
  if (!puzzle) throw new ApiError(404, "not_found", "No puzzle today.");
  if (!Number.isInteger(input.index) || input.index < 0) {
    throw new ApiError(409, "bad_index", "Guesses must use the next index.");
  }

  return tx(async (db) => {
    let game = await db.one<GameRow>(
      `SELECT id, player_id, mode, day::text AS day, puzzle_id, puzzle_number, status, box, snapshot, closed_by_reset
       FROM games WHERE player_id = $1 AND mode = $2 AND day = $3 FOR UPDATE`,
      [input.playerId, input.mode, today],
    );
    if (!game) {
      if (input.index !== 0) throw new ApiError(409, "bad_index", "The first guess uses index 0.");
      game = await db.one<GameRow>(
        `INSERT INTO games (player_id, mode, day, puzzle_id, puzzle_number, status, points, snapshot)
         VALUES ($1, $2, $3, $4, $5, 'open', 0, $6::jsonb)
         RETURNING id, player_id, mode, day::text AS day, puzzle_id, puzzle_number, status, box, snapshot, closed_by_reset`,
        [input.playerId, input.mode, today, puzzle.id, puzzle.puzzle_number, JSON.stringify(asPayload(puzzle.payload))],
      );
      if (!game) throw new Error("game insert failed");
    }
    const rows = await db.all<{ index: number; guess: string; feedback: Feedback }>(
      `SELECT index, guess, feedback FROM guesses WHERE game_id = $1 ORDER BY index`,
      [game.id],
    );
    const entries: Entry[] = rows.map((row) => ({ index: row.index, guess: row.guess, feedback: asFeedback(row.feedback) }));
    if (game.status !== "open") {
      if (input.index < entries.length && sameGuess(input.mode, entries[input.index].guess, input.guess)) {
        return submitted(db, game, entries, today, input.playerId, false);
      }
      throw new ApiError(409, "game_finished", "This game is already finished.");
    }
    if (input.index < entries.length) {
      if (sameGuess(input.mode, entries[input.index].guess, input.guess)) {
        return submitted(db, game, entries, today, input.playerId, false);
      }
      throw new ApiError(409, "bad_index", "That slot already has a different guess.");
    }
    if (input.index !== entries.length) throw new ApiError(409, "bad_index", "Guesses must use the next index.");
    if (entries.length >= maxGuesses(input.mode)) throw new ApiError(409, "game_finished", "This game is already finished.");

    const payload = asPayload(game.snapshot);
    const characters = await traitsFor(db, input.mode === "verse" || input.mode === "shakespeare" ? [] : [input.guess]);
    const applied = applyGuess(payload, entries, input.guess, characters);
    if (!applied.ok) {
      const status = applied.code === "game_finished" ? 409 : 400;
      throw new ApiError(status, applied.code, applied.message);
    }
    await db.all(`INSERT INTO guesses (game_id, index, guess, feedback) VALUES ($1, $2, $3, $4::jsonb)`, [
      game.id,
      applied.entry.index,
      applied.entry.guess,
      JSON.stringify(applied.entry.feedback),
    ]);
    const next = [...entries, applied.entry];
    const firstStart = entries.length === 0;
    if (applied.finished) {
      const outcome = scoreGame(input.mode, next, false);
      await db.all(
        `UPDATE games SET status = $2, box = $3, points = $4, finished_at = now() WHERE id = $1`,
        [game.id, outcome.status, outcome.box, outcome.points],
      );
      game = { ...game, status: outcome.status, box: outcome.box };
    }
    return submitted(db, game, next, today, input.playerId, firstStart || applied.finished);
  });
}

export async function submitGuess(input: GuessInput): Promise<SubmittedGuess> {
  try {
    return await submitOnce(input);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return submitOnce(input);
  }
}
