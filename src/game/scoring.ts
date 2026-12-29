import { maxGuesses, type Mode } from "../modes.ts";
import type { Entry } from "./types.ts";

export type ScoredBox = "green" | "yellow" | "orange" | "red";

/** Finished Emoji solve on the API, cards, and PNG marks. U+2713 CHECK MARK. */
export const EMOJI_SOLVED_LABEL = "✓";
/** Finished Emoji miss on the API, cards, and PNG marks. U+2717 BALLOT X. */
export const EMOJI_MISSED_LABEL = "✗";
/** Finished Emoji solve in plain-text summaries. */
export const EMOJI_SOLVED_TEXT = "✅";
/** Finished Emoji miss in plain-text summaries. */
export const EMOJI_MISSED_TEXT = "❌";
/** Hidden points for a solved Emoji game. A miss is 0. */
export const EMOJI_SOLVED_POINTS = 3;
/**
 * Max hidden points in one Pacific day: Classic 6 + Quote 6 + Emoji 3 + Verse 6
 * + Scripture or Shakespeare 6.
 */
export const MAX_DAILY_POINTS = 27;

/**
 * Per-mode color scale. Change a mode here. Do not copy the mapping elsewhere.
 *
 * `guess-scale` — solved on guess 1 or 2 is green, 3 or 4 yellow, 5 or 6 orange, a miss is red.
 * `guess-scale-placeholder` — the same 1–6 rule, for a mode that does not fit that scale.
 *   A count above 6 stays orange until the designer sets a real scale. No mode uses this today.
 * `pass-fail` — Emoji. Any solve within the guess cap is green. A miss is red.
 * `rounds-correct` — Scripture or Shakespeare. `guessCount` is rounds right out of 3:
 *   3 green, 2 yellow, 1 orange, 0 red. `solved` is not used.
 */
export type ResultColorScale = "guess-scale" | "guess-scale-placeholder" | "pass-fail" | "rounds-correct";

export const RESULT_COLOR_SCALE: Record<Mode, ResultColorScale> = {
  classic: "guess-scale",
  quote: "guess-scale",
  emoji: "pass-fail",
  verse: "guess-scale",
  shakespeare: "rounds-correct",
};

/** Modes left on the undecided scale. Empty: classic, quote, and verse are 6-guess games. */
export const PLACEHOLDER_RESULT_COLOR_MODES: readonly Mode[] = (
  Object.entries(RESULT_COLOR_SCALE) as Array<[Mode, ResultColorScale]>
).flatMap(([mode, scale]) => (scale === "guess-scale-placeholder" ? [mode] : []));

export type Outcome = {
  status: "open" | "solved" | "missed";
  box: ScoredBox | null;
  points: number;
};

function isCorrect(entry: Entry): boolean {
  return entry.feedback.correct === true;
}

function guessScaleColor(solved: boolean, guessCount: number): ScoredBox {
  if (!solved || guessCount < 1) return "red";
  if (guessCount <= 2) return "green";
  if (guessCount <= 4) return "yellow";
  // 5–6, and any higher count. Higher counts are the placeholder bucket.
  return "orange";
}

function passFailColor(solved: boolean, guessCount: number): ScoredBox {
  return solved && guessCount >= 1 ? "green" : "red";
}

function roundsCorrectColor(correct: number): ScoredBox {
  if (correct >= 3) return "green";
  if (correct === 2) return "yellow";
  if (correct === 1) return "orange";
  return "red";
}

/**
 * Color of a finished day's result.
 *
 * Guess-scale modes: `solved` is whether the answer was found, and `guessCount` is how many
 * guesses were used. Emoji: `solved` is whether the answer was found within the guess cap.
 * Scripture or Shakespeare: `guessCount` is how many rounds were right.
 */
export function resultColor(solved: boolean, guessCount: number, mode: Mode): ScoredBox {
  const scale = RESULT_COLOR_SCALE[mode];
  if (scale === "rounds-correct") return roundsCorrectColor(guessCount);
  if (scale === "pass-fail") return passFailColor(solved, guessCount);
  return guessScaleColor(solved, guessCount);
}

/** The `solved` flag and the count `resultColor` expects for this mode's scale. */
export function resultFacts(mode: Mode, entries: Entry[]): { solved: boolean; guessCount: number } {
  if (RESULT_COLOR_SCALE[mode] === "rounds-correct") {
    return {
      solved: entries.length >= maxGuesses(mode),
      guessCount: entries.filter(isCorrect).length,
    };
  }
  const solvedAt = entries.findIndex(isCorrect);
  if (solvedAt >= 0) return { solved: true, guessCount: solvedAt + 1 };
  return { solved: false, guessCount: entries.length };
}

function isScoredBox(value: string | null | undefined): value is ScoredBox {
  return value === "green" || value === "yellow" || value === "orange" || value === "red";
}

/**
 * Color to show for a stored finished game. Guess rows are recounted with `resultColor`,
 * so a box saved under an older rule is not what players see. A row with no guesses keeps
 * `storedBox`, because there is nothing to recount.
 *
 * Guess-scale and pass-fail modes use `guessesUsed` (the game stops on the solving guess).
 * Scripture or Shakespeare uses `correctCount`.
 */
export function storedResultColor(
  mode: Mode,
  status: "solved" | "missed",
  guessesUsed: number,
  correctCount: number,
  storedBox: string | null,
): ScoredBox | null {
  const used = Number(guessesUsed);
  const correct = Number(correctCount);
  if (!Number.isFinite(used) || !Number.isFinite(correct) || (used <= 0 && correct <= 0)) {
    return clampStoredBox(mode, status, isScoredBox(storedBox) ? storedBox : null);
  }
  const guessCount = RESULT_COLOR_SCALE[mode] === "rounds-correct" ? correct : used;
  return clampStoredBox(mode, status, resultColor(status === "solved", guessCount, mode));
}

/** Emoji never shows yellow or orange. A finished solve is green and a miss is red. */
function clampStoredBox(mode: Mode, status: "solved" | "missed", box: ScoredBox | null): ScoredBox | null {
  if (mode !== "emoji") return box;
  return status === "solved" ? "green" : "red";
}

/** Plain-text board glyph. Emoji uses ✅ / ❌; other modes keep the color square. */
export function boardBoxGlyph(mode: Mode, box: string): string {
  if (mode === "emoji") {
    if (box === "green") return EMOJI_SOLVED_TEXT;
    if (box === "red") return EMOJI_MISSED_TEXT;
    return "⬛";
  }
  switch (box) {
    case "green":
      return "🟩";
    case "yellow":
      return "🟨";
    case "orange":
      return "🟧";
    case "red":
      return "🟥";
    case "white":
      return "⬜";
    default:
      return "⬛";
  }
}

function guessGamePoints(mode: Mode, guessCount: number): number {
  if (RESULT_COLOR_SCALE[mode] === "pass-fail") return EMOJI_SOLVED_POINTS;
  return 7 - guessCount;
}

export function scoreGuessGame(mode: Mode, entries: Entry[], closedByReset: boolean): Outcome {
  const facts = resultFacts(mode, entries);
  if (facts.solved) {
    return {
      status: "solved",
      box: resultColor(true, facts.guessCount, mode),
      points: guessGamePoints(mode, facts.guessCount),
    };
  }
  if (closedByReset || entries.length >= maxGuesses(mode)) {
    return { status: "missed", box: resultColor(false, facts.guessCount, mode), points: 0 };
  }
  return { status: "open", box: null, points: 0 };
}

export function scoreShakespeare(entries: Entry[], closedByReset: boolean): Outcome {
  const facts = resultFacts("shakespeare", entries);
  const finished = entries.length >= maxGuesses("shakespeare");
  if (!finished && !closedByReset) {
    return { status: "open", box: null, points: 0 };
  }
  return {
    status: finished ? "solved" : "missed",
    box: resultColor(finished, facts.guessCount, "shakespeare"),
    points: facts.guessCount * 2,
  };
}

export function scoreGame(mode: Mode, entries: Entry[], closedByReset: boolean): Outcome {
  return mode === "shakespeare" ? scoreShakespeare(entries, closedByReset) : scoreGuessGame(mode, entries, closedByReset);
}

export function resultLabel(mode: Mode, outcome: Outcome, entries: Entry[]): string | undefined {
  if (outcome.status === "open") return undefined;
  if (RESULT_COLOR_SCALE[mode] === "pass-fail") {
    return outcome.status === "solved" ? EMOJI_SOLVED_LABEL : EMOJI_MISSED_LABEL;
  }
  const cap = maxGuesses(mode);
  if (mode === "shakespeare") {
    return `${entries.filter(isCorrect).length}/${cap}`;
  }
  if (outcome.status === "missed") return `X/${cap}`;
  return `${entries.length}/${cap}`;
}
