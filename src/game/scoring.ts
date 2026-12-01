import type { Mode } from "../modes.ts";
import type { Entry } from "./types.ts";

export type ScoredBox = "green" | "yellow" | "orange" | "red";

export type Outcome = {
  status: "open" | "solved" | "missed";
  box: ScoredBox | null;
  points: number;
};

function isCorrect(entry: Entry): boolean {
  return entry.feedback.correct === true;
}

function roundsRight(entries: Entry[]): number {
  return entries.filter(isCorrect).length;
}

export function scoreGuessGame(entries: Entry[], closedByReset: boolean): Outcome {
  const solvedAt = entries.findIndex(isCorrect);
  if (solvedAt >= 0) {
    const used = solvedAt + 1;
    return {
      status: "solved",
      box: used <= 1 ? "green" : used <= 3 ? "yellow" : "orange",
      points: 7 - used,
    };
  }
  if (closedByReset || entries.length >= 6) {
    return { status: "missed", box: "red", points: 0 };
  }
  return { status: "open", box: null, points: 0 };
}

export function scoreShakespeare(entries: Entry[], closedByReset: boolean): Outcome {
  const right = roundsRight(entries);
  const finished = entries.length >= 3;
  if (!finished && !closedByReset) {
    return { status: "open", box: null, points: 0 };
  }
  const misses = 3 - right;
  const box: ScoredBox = misses <= 0 ? "green" : misses === 1 ? "yellow" : "red";
  return {
    status: finished ? "solved" : "missed",
    box,
    points: right * 2,
  };
}

export function scoreGame(mode: Mode, entries: Entry[], closedByReset: boolean): Outcome {
  return mode === "shakespeare" ? scoreShakespeare(entries, closedByReset) : scoreGuessGame(entries, closedByReset);
}

export function resultLabel(mode: Mode, outcome: Outcome, entries: Entry[]): string | undefined {
  if (outcome.status === "open") return undefined;
  if (mode === "shakespeare") {
    return `${entries.filter(isCorrect).length}/3`;
  }
  if (outcome.status === "missed") return "X/6";
  return `${entries.length}/6`;
}
