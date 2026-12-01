import { addDays, compareIso } from "../time.ts";
import type { Mode } from "../modes.ts";
import { MODE_ORDER } from "../modes.ts";

export type FinishedDay = {
  day: string;
  mode: Mode;
  status: "solved" | "missed";
  box: string;
};

export type PuzzleDay = { day: string; mode: Mode };

type Mark = "qualify" | "break" | "skip" | "pending";

function daysBetween(start: string, end: string): string[] {
  const days: string[] = [];
  if (compareIso(start, end) > 0) return days;
  let cursor = start;
  for (let guard = 0; guard < 4000 && compareIso(cursor, end) <= 0; guard += 1) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

function walk(today: string, mark: (day: string) => Mark): { current: number; best: number } {
  const earliest = addDays(today, -3999);
  let current = 0;
  let best = 0;
  let running = 0;
  for (const day of daysBetween(earliest, today)) {
    const kind = mark(day);
    if (kind === "skip") continue;
    if (kind === "qualify") {
      running += 1;
      best = Math.max(best, running);
      continue;
    }
    if (kind === "pending") continue;
    running = 0;
  }
  const anchorKind = mark(today);
  const start = anchorKind === "qualify" || anchorKind === "skip" ? today : addDays(today, -1);
  if (mark(today) !== "break") {
    let cursor = start;
    for (let guard = 0; guard < 4000; guard += 1) {
      const kind = mark(cursor);
      if (kind === "skip") {
        cursor = addDays(cursor, -1);
        continue;
      }
      if (kind !== "qualify") break;
      current += 1;
      cursor = addDays(cursor, -1);
    }
  }
  best = Math.max(best, current);
  return { current, best };
}

function modesWithPuzzle(puzzles: PuzzleDay[], day: string): Mode[] {
  return MODE_ORDER.filter((mode) => puzzles.some((puzzle) => puzzle.day === day && puzzle.mode === mode));
}

export function dailyStreak(games: FinishedDay[], today: string): { current: number; best: number } {
  const played = new Set(games.map((game) => game.day));
  return walk(today, (day) => {
    if (played.has(day)) return "qualify";
    if (day === today) return "pending";
    return "break";
  });
}

export function fullDayStreak(games: FinishedDay[], puzzles: PuzzleDay[], today: string): { current: number; best: number } {
  return walk(today, (day) => {
    const required = modesWithPuzzle(puzzles, day);
    if (required.length === 0) return "skip";
    const finished = new Set(games.filter((game) => game.day === day).map((game) => game.mode));
    const complete = required.every((mode) => finished.has(mode));
    if (complete) return "qualify";
    if (day === today) return "pending";
    return "break";
  });
}

export function gameStreak(games: FinishedDay[], puzzles: PuzzleDay[], mode: Mode, today: string): { current: number; best: number } {
  const played = new Set(games.filter((game) => game.mode === mode).map((game) => game.day));
  const scheduled = new Set(puzzles.filter((puzzle) => puzzle.mode === mode).map((puzzle) => puzzle.day));
  return walk(today, (day) => {
    if (!scheduled.has(day)) return "skip";
    if (played.has(day)) return "qualify";
    if (day === today) return "pending";
    return "break";
  });
}

export function solveStreak(games: FinishedDay[], puzzles: PuzzleDay[], mode: Mode, today: string): { current: number; best: number } {
  const scheduled = new Set(puzzles.filter((puzzle) => puzzle.mode === mode).map((puzzle) => puzzle.day));
  return walk(today, (day) => {
    if (!scheduled.has(day)) return "skip";
    const game = games.find((item) => item.mode === mode && item.day === day);
    if (!game) return day === today ? "pending" : "break";
    return game.status === "solved" ? "qualify" : "break";
  });
}

export function perfectStreak(games: FinishedDay[], puzzles: PuzzleDay[], mode: Mode, today: string): { current: number; best: number } {
  const scheduled = new Set(puzzles.filter((puzzle) => puzzle.mode === mode).map((puzzle) => puzzle.day));
  return walk(today, (day) => {
    if (!scheduled.has(day)) return "skip";
    const game = games.find((item) => item.mode === mode && item.day === day);
    if (!game) return day === today ? "pending" : "break";
    return game.box === "green" ? "qualify" : "break";
  });
}
