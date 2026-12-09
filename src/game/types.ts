import type { Mode, PublicMode } from "../modes.ts";

export type ClassicTraits = {
  testament: string;
  firstBook: string;
  roles: string[];
  tribe: string;
  era: string;
  gender: string;
};

export type ClassicPayload = {
  kind: "classic";
  characterId: string;
  name: string;
  /** Server-only. The name the letter mask and reveal use. */
  displayName?: string;
  firstLetter: string;
  description: string;
  reference?: string;
  traits: ClassicTraits;
  /** The one trivia line for this puzzle. Absent when the puzzle has none. */
  trivia?: string;
};

export type QuotePayload = {
  kind: "quote";
  text: string;
  book: string;
  chapter: number;
  firstLetter: string;
  speakerId: string;
  speakerName: string;
  /** Server-only display name. The first-letter hint and reveal use it. */
  displayName?: string;
  ref: string;
};

export type EmojiEntry = { emoji: string; meaning: string };

export type EmojiPayload = {
  kind: "emoji";
  characterId: string;
  name: string;
  emoji: EmojiEntry[];
  hint: string;
  eventRef?: string;
};

export type VersePayload = {
  kind: "verse";
  text: string;
  book: string;
  bookId: string;
  testament: string;
  section: string;
  chapters: number;
  ref: string;
};

export type RoundPayload = {
  source: "scripture" | "shakespeare";
  attribution: string;
  text: string;
};

export type ShakespearePayload = {
  kind: "shakespeare";
  rounds: RoundPayload[];
};

export type PuzzlePayload = ClassicPayload | QuotePayload | EmojiPayload | VersePayload | ShakespearePayload;

export type TraitName = "testament" | "book" | "role" | "people" | "era" | "gender";

export type TraitFeedback = {
  value: string;
  color: "green" | "yellow" | "gray";
  arrow?: "up" | "down";
  not_stated?: true;
};

export type Feedback =
  | { type: "classic"; traits: Record<TraitName, TraitFeedback>; correct?: boolean }
  | { type: "verse"; book: string; color: "green" | "yellow" | "white" | "gray"; arrow?: "up" | "down"; correct?: boolean }
  | { type: "quote"; correct: boolean }
  | { type: "emoji"; correct: boolean }
  | { type: "scripture-or-shakespeare"; correct: boolean; source: "scripture" | "shakespeare" };

export type Prompt =
  | { type: "classic"; text: "Name the character"; trivia?: string }
  | { type: "text"; text: string }
  | { type: "emoji"; emoji: string[] }
  | { type: "passage"; text: string; round: number; total: number };

export type Entry = {
  index: number;
  guess: string;
  feedback: Feedback;
};

export type Hint = { id: string; value: string };

export type RevealRound = {
  text: string;
  source: "scripture" | "shakespeare";
  attribution: string;
  correct: boolean;
};

export type Reveal = {
  answer: string;
  reference?: string;
  description?: string;
  character_id?: string;
  emoji?: EmojiEntry[];
  rounds?: RevealRound[];
  portrait_url?: string;
};

export type TraitCharacter = {
  id: string;
  testament: string | null;
  firstBook: string | null;
  roles: string[] | null;
  tribe: string | null;
  era: string | null;
  gender: string | null;
};

export type GameStatus = "not_started" | "in_progress" | "finished";

export type StreakStat = { current: number; best: number };

export type StreakView = {
  game: StreakStat;
  solve: StreakStat;
  perfect: StreakStat;
  daily: StreakStat;
};

export type GameView = {
  game: PublicMode;
  puzzle_number: number | null;
  status: GameStatus;
  outcome?: "solved" | "missed";
  result?: string;
  prompt: Prompt;
  hints_unlocked: Hint[];
  entries: Entry[];
  max_guesses: number;
  box?: "green" | "yellow" | "orange" | "red";
  guesses_used?: number;
  reveal?: Reveal;
  streak?: StreakView;
  closed_by_reset?: boolean;
};

export function payloadKind(payload: PuzzlePayload): Mode {
  return payload.kind === "shakespeare" ? "shakespeare" : payload.kind;
}
