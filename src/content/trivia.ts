/**
 * Census ids that name the same person as a bibdle.app trivia id.
 * Puzzle-to-line choices stay in the encrypted trivia bundle.
 */
const CENSUS_TRIVIA_IDS: Readonly<Record<string, string>> = {
  elisabeth: "elizabeth",
  "john-the-apostle": "john-apostle",
  "james-1": "james",
  "james-3": "james-the-just",
  "joseph-1": "joseph",
  "joseph-6": "joseph-of-nazareth",
  "joseph-7": "joseph-of-arimathea",
  "mary-1": "mary",
  "mary-3": "mary-of-bethany",
  "jesus-1": "jesus",
  saul: "saul-king",
};

export const TRIVIA_CIPHERTEXT = "trivia.classic.json.gz.age";

type CharacterLines = {
  displayName: string;
  lines: string[];
};

export type TriviaApply = {
  problems: string[];
  displayNames: Map<string, string>;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const GENDERED = new RegExp(
  `(?<![\\p{L}])(${[
    "he", "she", "him", "her", "his", "hers", "himself", "herself",
    "man", "men", "woman", "women", "male", "female", "boy", "girl",
    "wife", "wives", "husband", "son", "sons", "daughter", "daughters",
    "father", "mother", "brother", "brothers", "sister", "sisters",
    "king", "queen", "prince", "princess", "widow", "widower", "lady", "lord",
    "grandson", "granddaughter", "grandfather", "grandmother", "uncle", "aunt",
    "nephew", "niece", "bride", "bridegroom", "groom", "priestess", "prophetess",
    "mistress", "concubine", "virgin", "maiden", "patriarch", "matriarch",
  ].join("|")})(?![\\p{L}])`,
  "iu",
);

/** A Classic clue line must not give away the Gender column. */
export function revealsGender(line: string): boolean {
  return GENDERED.test(line);
}

/** Whole name or alias, case-insensitive. Short fragments are ignored. */
export function mentionsAnswerName(line: string, name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length < 2) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(line);
}

/**
 * Copy each puzzle's recorded line onto that puzzle.
 * Refs, other lines, and the choice list are not copied.
 * `line_index` is 0-based: index 0 is the first line.
 */
export function applyTriviaBundle(classic: unknown, bundle: unknown): TriviaApply {
  const problems: string[] = [];
  const displayNames = new Map<string, string>();
  if (!Array.isArray(classic)) {
    problems.push("classic puzzles are missing");
    return { problems, displayNames };
  }
  if (!isObject(bundle)) {
    problems.push("trivia bundle is not an object");
    return { problems, displayNames };
  }
  if (bundle.line_index_base !== 0) {
    problems.push("trivia line_index_base is not 0");
    return { problems, displayNames };
  }
  if (!Array.isArray(bundle.characters) || !Array.isArray(bundle.classic_puzzle_lines)) {
    problems.push("trivia bundle is missing characters or choices");
    return { problems, displayNames };
  }

  const characters = new Map<string, CharacterLines>();
  for (const raw of bundle.characters) {
    if (!isObject(raw) || typeof raw.character_id !== "string" || typeof raw.display_name !== "string" || !Array.isArray(raw.trivia)) {
      problems.push("trivia character is missing an id");
      continue;
    }
    const lines: string[] = [];
    for (const entry of raw.trivia) {
      if (!isObject(entry) || typeof entry.text !== "string") {
        lines.push("");
        continue;
      }
      lines.push(entry.text.trim());
    }
    const displayName = raw.display_name.trim();
    characters.set(raw.character_id, { displayName, lines });
    if (displayName) displayNames.set(raw.character_id, displayName);
  }
  for (const [censusId, triviaId] of Object.entries(CENSUS_TRIVIA_IDS)) {
    const shown = displayNames.get(triviaId);
    if (shown) displayNames.set(censusId, shown);
  }

  const puzzles = new Map<string, Record<string, unknown>>();
  for (const puzzle of classic) {
    if (isObject(puzzle) && typeof puzzle.id === "string") puzzles.set(puzzle.id, puzzle);
  }

  const chosen = new Set<string>();
  for (const raw of bundle.classic_puzzle_lines) {
    if (!isObject(raw) || typeof raw.puzzle_id !== "string") {
      problems.push("trivia choice is missing a puzzle");
      continue;
    }
    const puzzleId = raw.puzzle_id;
    if (chosen.has(puzzleId)) {
      problems.push(`${puzzleId} has more than one trivia choice`);
      continue;
    }
    chosen.add(puzzleId);
    const puzzle = puzzles.get(puzzleId);
    if (!puzzle) {
      problems.push(`${puzzleId} trivia choice has no puzzle`);
      continue;
    }
    if (typeof raw.character_id !== "string" || puzzle.character_id !== raw.character_id) {
      problems.push(`${puzzleId} trivia character does not match the puzzle`);
      continue;
    }
    if (typeof raw.trivia_character_id !== "string" || typeof raw.line_index !== "number" || !Number.isInteger(raw.line_index) || raw.line_index < 0) {
      problems.push(`${puzzleId} trivia line is missing`);
      continue;
    }
    const character = characters.get(raw.trivia_character_id);
    const line = character?.lines[raw.line_index];
    if (!character || !line) {
      problems.push(`${puzzleId} trivia line is missing`);
      continue;
    }
    puzzle.trivia = line;
    if (character.displayName) puzzle.display_name = character.displayName;
    displayNames.set(raw.character_id, character.displayName);
    displayNames.set(raw.trivia_character_id, character.displayName);
  }

  for (const puzzle of puzzles.values()) {
    if (typeof puzzle.id !== "string" || chosen.has(puzzle.id)) continue;
    delete puzzle.trivia;
  }
  return { problems, displayNames };
}

export function assignDisplayName(
  puzzles: unknown,
  idKey: "character_id" | "speaker_id",
  names: Map<string, string>,
): void {
  if (!Array.isArray(puzzles)) return;
  for (const puzzle of puzzles) {
    if (!isObject(puzzle)) continue;
    if (typeof puzzle.display_name === "string" && puzzle.display_name.trim()) continue;
    const id = puzzle[idKey];
    if (typeof id !== "string") continue;
    const shown = names.get(id);
    if (shown) puzzle.display_name = shown;
  }
}
