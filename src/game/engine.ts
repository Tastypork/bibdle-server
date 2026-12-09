import { bookById } from "../content/books.ts";
import { playerFacingName, poolById } from "../content/character-pool.ts";
import { maxGuesses, publicMode, type Mode } from "../modes.ts";
import { classicTiles, verseTile } from "./feedback.ts";
import { firstLetterOf, leadingLetters } from "./letters.ts";
import { resultLabel, scoreGame } from "./scoring.ts";
import type {
  ClassicPayload,
  Entry,
  Feedback,
  GameView,
  Hint,
  Prompt,
  PuzzlePayload,
  QuotePayload,
  Reveal,
  TraitCharacter,
  TraitFeedback,
  TraitName,
} from "./types.ts";

export type Reject = { ok: false; code: "invalid_guess" | "game_finished"; message: string };
export type Applied = { ok: true; entry: Entry; finished: boolean };

function wrongCount(entries: Entry[]): number {
  return entries.filter((entry) => !entry.feedback.correct).length;
}

function alreadyFinished(mode: Mode, entries: Entry[]): boolean {
  if (entries.some((entry) => entry.feedback.correct) && mode !== "shakespeare") return true;
  return entries.length >= maxGuesses(mode);
}

export function applyGuess(
  payload: PuzzlePayload,
  prior: Entry[],
  guess: string,
  characters: Map<string, TraitCharacter>,
  personOf: (id: string) => string = (id) => id,
): Applied | Reject {
  const mode = payload.kind;
  if (alreadyFinished(mode, prior)) {
    return { ok: false, code: "game_finished", message: "This game is already finished." };
  }
  const trimmed = guess.trim();
  if (!trimmed) {
    return { ok: false, code: "invalid_guess", message: "Choose a guess from the list." };
  }

  const repeated =
    mode === "classic" || mode === "quote" || mode === "emoji"
      ? prior.some((entry) => personOf(entry.guess) === personOf(trimmed))
      : mode !== "shakespeare" && prior.some((entry) => entry.guess === trimmed);
  if (repeated) {
    return { ok: false, code: "invalid_guess", message: "You already guessed that." };
  }

  const feedback = feedbackFor(payload, trimmed, prior.length, characters, personOf);
  if (!feedback) {
    return { ok: false, code: "invalid_guess", message: rejectionMessage(payload) };
  }
  const entry: Entry = { index: prior.length, guess: normalizeStoredGuess(payload, trimmed), feedback };
  const finished = alreadyFinished(mode, [...prior, entry]);
  return { ok: true, entry, finished };
}

function normalizeStoredGuess(payload: PuzzlePayload, guess: string): string {
  if (payload.kind !== "shakespeare") return guess;
  return guess.toLowerCase();
}

function rejectionMessage(payload: PuzzlePayload): string {
  if (payload.kind === "shakespeare") return "Choose Scripture or Shakespeare.";
  if (payload.kind === "verse") return "That book is not on the list.";
  return "That name is not on the list.";
}

function characterAnswer(payload: PuzzlePayload): string | null {
  if (payload.kind === "classic" || payload.kind === "emoji") return payload.characterId;
  if (payload.kind === "quote") return payload.speakerId;
  return null;
}

function feedbackFor(
  payload: PuzzlePayload,
  guess: string,
  index: number,
  characters: Map<string, TraitCharacter>,
  personOf: (id: string) => string,
): Feedback | null {
  if (payload.kind === "classic") {
    const answer = characterAnswer(payload) ?? "";
    const known = characters.has(guess) || poolById(guess) !== undefined || personOf(guess) === personOf(answer);
    if (!known) return null;
    const same = personOf(guess) === personOf(answer);
    const trait = characters.get(guess) ?? {
      id: guess,
      testament: null,
      firstBook: null,
      roles: null,
      tribe: null,
      era: null,
      gender: null,
    };
    const tiles = classicTiles(payload.traits, trait, same);
    const traits = {} as Record<TraitName, TraitFeedback>;
    for (const tile of tiles) {
      traits[tile.trait] = {
        value: tile.value,
        color: tile.color,
        ...(tile.arrow ? { arrow: tile.arrow } : {}),
        ...(tile.not_stated ? { not_stated: true } : {}),
      };
    }
    return { type: "classic", correct: same, traits };
  }
  if (payload.kind === "quote") {
    const answer = payload.speakerId;
    const known = characters.has(guess) || poolById(guess) !== undefined || personOf(guess) === personOf(answer);
    if (!known) return null;
    return { type: "quote", correct: personOf(guess) === personOf(answer) };
  }
  if (payload.kind === "emoji") {
    const answer = payload.characterId;
    const known = characters.has(guess) || poolById(guess) !== undefined || personOf(guess) === personOf(answer);
    if (!known) return null;
    return { type: "emoji", correct: personOf(guess) === personOf(answer) };
  }
  if (payload.kind === "verse") {
    const book = bookById(guess);
    if (!book) return null;
    const tile = verseTile(payload.bookId, book.id);
    return {
      type: "verse",
      correct: tile.correct,
      book: tile.value,
      color: tile.color,
      ...(tile.arrow ? { arrow: tile.arrow } : {}),
    };
  }
  const answer = guess.toLowerCase();
  if (answer !== "scripture" && answer !== "shakespeare") return null;
  const round = payload.rounds[index];
  if (!round) return null;
  return { type: "scripture-or-shakespeare", correct: answer === round.source, source: round.source };
}

function testamentLabel(value: string): string {
  return value.toLowerCase().startsWith("new") ? "New Testament" : "Old Testament";
}

function wrongAt(entries: Entry[], index: number): boolean {
  return entries[index]?.feedback.correct === false;
}

function classicShown(payload: ClassicPayload): string {
  return payload.displayName?.trim() || playerFacingName(payload.characterId, payload.name);
}

function quoteShown(payload: QuotePayload): string {
  return payload.displayName?.trim() || playerFacingName(payload.speakerId, payload.speakerName);
}

export function hintsFor(payload: PuzzlePayload, entries: Entry[]): Hint[] {
  const wrong = wrongCount(entries);
  if (payload.kind === "classic") {
    // First letter after the second wrong guess, second letter after the fifth.
    const count = [1, 4].filter((index) => wrongAt(entries, index)).length;
    const shown = leadingLetters(classicShown(payload), count);
    return shown ? [{ id: "letters", value: shown }] : [];
  }
  if (payload.kind === "quote") {
    // Book still unlocks before the last guess, so the v0.9.22 pool rule stays.
    const hints: Hint[] = [];
    if (wrongAt(entries, 0)) {
      const letter = firstLetterOf(quoteShown(payload));
      if (letter) hints.push({ id: "first_letter", value: letter });
    }
    if (wrongAt(entries, 2)) hints.push({ id: "book", value: payload.book });
    if (wrongAt(entries, 3)) hints.push({ id: "chapter", value: String(payload.chapter) });
    return hints;
  }
  if (payload.kind === "emoji") {
    return wrong >= payload.emoji.length ? [{ id: "hint", value: payload.hint }] : [];
  }
  if (payload.kind === "verse") {
    const hints: Hint[] = [];
    if (wrong >= 1) hints.push({ id: "testament", value: testamentLabel(payload.testament) });
    if (wrong >= 2) hints.push({ id: "section", value: payload.section });
    if (wrong >= 3) hints.push({ id: "chapters", value: String(payload.chapters) });
    return hints;
  }
  return [];
}

export function promptFor(payload: PuzzlePayload, entries: Entry[], finished: boolean): Prompt {
  if (payload.kind === "classic") {
    const trivia = payload.trivia?.trim();
    return { type: "classic", text: "Name the character", ...(trivia ? { trivia } : {}) };
  }
  if (payload.kind === "quote" || payload.kind === "verse") return { type: "text", text: payload.text };
  if (payload.kind === "emoji") {
    const shown = finished ? payload.emoji.length : Math.min(payload.emoji.length, 1 + wrongCount(entries));
    return { type: "emoji", emoji: payload.emoji.slice(0, shown).map((item) => item.emoji) };
  }
  const index = Math.min(entries.length, payload.rounds.length - 1);
  const round = payload.rounds[finished ? payload.rounds.length - 1 : index];
  return { type: "passage", text: round.text, round: finished ? payload.rounds.length : index + 1, total: 3 };
}

export function revealFor(payload: PuzzlePayload, entries: Entry[], finished: boolean): Reveal | undefined {
  if (!finished) return undefined;
  if (payload.kind === "classic") {
    return {
      answer: classicShown(payload),
      ...(payload.reference ? { reference: payload.reference } : {}),
      description: payload.description,
      character_id: payload.characterId,
    };
  }
  if (payload.kind === "quote") {
    return { answer: quoteShown(payload), reference: payload.ref, character_id: payload.speakerId };
  }
  if (payload.kind === "emoji") {
    return {
      answer: playerFacingName(payload.characterId, payload.name),
      ...(payload.eventRef ? { reference: payload.eventRef } : {}),
      character_id: payload.characterId,
      emoji: payload.emoji,
    };
  }
  if (payload.kind === "verse") {
    return { answer: bookById(payload.bookId)?.name ?? payload.book, reference: payload.ref };
  }
  const rounds = payload.rounds.map((round, index) => ({
    text: round.text,
    source: round.source,
    attribution: round.attribution,
    correct: entries[index]?.feedback.correct ?? false,
  }));
  return {
    answer: rounds.map((round) => round.source).join(", "),
    reference: rounds.map((round) => round.attribution).join(" · "),
    rounds,
  };
}

export function presentGame(input: {
  mode: Mode;
  payload: PuzzlePayload;
  entries: Entry[];
  puzzleNumber: number | null;
  closedByReset?: boolean;
}): GameView {
  const outcome = scoreGame(input.mode, input.entries, input.closedByReset ?? false);
  const finished = outcome.status !== "open";
  const view: GameView = {
    game: publicMode(input.mode),
    puzzle_number: input.puzzleNumber,
    status: finished ? "finished" : input.entries.length > 0 ? "in_progress" : "not_started",
    prompt: promptFor(input.payload, input.entries, finished),
    hints_unlocked: hintsFor(input.payload, input.entries),
    entries: input.entries.map(publicEntry),
    max_guesses: maxGuesses(input.mode),
  };
  if (input.entries.length > 0 || finished) view.guesses_used = input.entries.length;
  if (finished && outcome.box) {
    view.outcome = outcome.status === "solved" ? "solved" : "missed";
    view.box = outcome.box;
    view.result = resultLabel(input.mode, outcome, input.entries);
    view.reveal = revealFor(input.payload, input.entries, true);
    if (input.closedByReset) view.closed_by_reset = true;
  }
  return view;
}

function publicEntry(entry: Entry): Entry {
  if (entry.feedback.type === "classic") {
    return { ...entry, feedback: { type: "classic", traits: entry.feedback.traits } };
  }
  if (entry.feedback.type === "verse") {
    const { correct: _correct, ...feedback } = entry.feedback;
    return { ...entry, feedback };
  }
  return entry;
}

/** Visible text of a practice or daily response, for leak tests. */
export function responseHas(view: GameView, needle: string): boolean {
  return JSON.stringify(view).includes(needle);
}
