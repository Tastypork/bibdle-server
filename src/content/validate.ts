import { bookFromRef, bookNames, findBook } from "./books.ts";
import { characterScheduleProblems, playerFacingName, poolCharacterFor, type ScheduledCharacter } from "./character-pool.ts";
import { ContentError } from "../errors.ts";
import { buildCharacterGuessList, type GuessSource } from "./guess-list.ts";
import { MODES, parseMode, type Mode } from "../modes.ts";
import { puzzleNumberForDay } from "../time.ts";
import { canonicalEra, canonicalRole } from "../game/traits.ts";
import type { PuzzlePayload } from "../game/types.ts";
import { quoteSpeakerSharesBook } from "./quote-pool.ts";
import { mentionsAnswerName, revealsGender } from "./trivia.ts";

export type ModeFile = {
  mode?: string;
  puzzles?: unknown;
  schedule?: unknown;
  seed_ids?: unknown;
  census?: unknown;
  characters?: unknown;
  kjv?: unknown;
  shakespeare?: unknown;
};

export type ImportedCharacter = {
  id: string;
  name: string;
  aliases: string[];
  sameNameLabel: string | null;
  testament: string | null;
  firstBook: string | null;
  roles: string[] | null;
  tribe: string | null;
  era: string | null;
  gender: string | null;
};

export type ImportedPuzzle = {
  id: string;
  mode: Mode;
  day: string | null;
  practiceSeed: boolean;
  puzzleNumber: number | null;
  lockedAt: string | null;
  payload: PuzzlePayload;
  /** Authoring-only. Never stored in the payload or returned to a client. */
  prominence?: number | null;
};

export type ValidatedContent = {
  puzzles: ImportedPuzzle[];
  characters: ImportedCharacter[];
  warnings: string[];
};

type Kjv = {
  edition: string;
  books: string[];
  verses: Record<string, string>;
  psalm_titles?: Record<string, string>;
};

type CharacterDraft = ImportedCharacter & {
  classicSupportable: boolean;
  disputed: boolean;
  labelRef: string | null;
};

type ScheduleItem = {
  mode: Mode;
  day: string;
  puzzleId: string;
  puzzleNumber: number;
  lockedAt: string | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function stringList(value: unknown, label: string, problems: string[]): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    problems.push(`${label} must be an array of strings`);
    return [];
  }
  return value;
}

function canonicalGender(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  if (text === "male") return "Male";
  if (text === "female") return "Female";
  return undefined;
}

function canonicalTestament(value: string): "Old" | "New" | undefined {
  const text = value.trim().toLowerCase();
  if (text === "old" || text === "ot" || text.startsWith("old")) return "Old";
  if (text === "new" || text === "nt" || text.startsWith("new")) return "New";
  return undefined;
}

function asKjv(value: unknown, problems: string[]): Kjv | undefined {
  if (!isObject(value)) {
    problems.push("kjv.json must be an object");
    return undefined;
  }
  if (typeof value.edition !== "string" || !Array.isArray(value.books) || !isObject(value.verses)) {
    problems.push("kjv is missing edition, books, or verses");
    return undefined;
  }
  const books = value.books.filter((item): item is string => typeof item === "string");
  const expected = bookNames();
  if (books.length !== expected.length || books.some((name, index) => name !== expected[index])) {
    problems.push("kjv.books must be the 66 canonical book names in order");
  }
  const verses: Record<string, string> = {};
  for (const [ref, text] of Object.entries(value.verses)) {
    if (typeof text !== "string") {
      problems.push(`kjv verse ${ref} is not a string`);
      continue;
    }
    verses[ref] = text;
  }
  const titles: Record<string, string> = {};
  if (value.psalm_titles !== undefined) {
    if (!isObject(value.psalm_titles)) problems.push("psalm_titles must be an object");
    else {
      for (const [psalm, title] of Object.entries(value.psalm_titles)) {
        if (typeof title !== "string") problems.push(`psalm title ${psalm} is not a string`);
        else titles[psalm] = title;
      }
    }
  }
  for (const [psalm, title] of Object.entries(titles)) {
    for (const [ref, text] of Object.entries(verses)) {
      if ((ref.startsWith(`${psalm}:`) || ref.startsWith(`${psalm} `)) && text.includes(title)) {
        problems.push(`${ref} includes its psalm title; titles stay out of verse text`);
      }
    }
  }
  return { edition: value.edition, books, verses, psalm_titles: titles };
}

function versesForRef(ref: string, kjv: Kjv): string[] | undefined {
  const match = ref.trim().match(/^(.*)\s+(\d+):(\d+)(?:-(\d+))?$/);
  if (!match) return undefined;
  const [, book, chapter, startText, endText] = match;
  const start = Number(startText);
  const end = endText ? Number(endText) : start;
  if (end < start) return undefined;
  const verses: string[] = [];
  for (let verse = start; verse <= end; verse += 1) {
    const text = kjv.verses[`${book} ${chapter}:${verse}`];
    if (text === undefined) return undefined;
    verses.push(text);
  }
  return verses;
}

/** Join the verses named by `Book C:V` or `Book C:A-B` with one space. Undefined when the ref or any verse is missing. */
export function referencedPassage(ref: string, kjv: Kjv): string | undefined {
  const verses = versesForRef(ref, kjv);
  if (!verses) return undefined;
  return verses.join(" ");
}

function scriptureAgainstRef(
  text: string,
  kjv: Kjv | undefined,
  ref: string,
  how: "exact" | "substring",
): "ok" | "unknown_ref" | "mismatch" {
  if (!kjv || !text) return "unknown_ref";
  const joined = referencedPassage(ref, kjv);
  if (joined === undefined) return "unknown_ref";
  if (how === "exact") return text === joined ? "ok" : "mismatch";
  return joined.includes(text) ? "ok" : "mismatch";
}

function noteScripture(
  id: string,
  text: string,
  kjv: Kjv | undefined,
  ref: string,
  how: "exact" | "substring",
  problems: string[],
): void {
  const check = scriptureAgainstRef(text, kjv, ref, how);
  if (check === "unknown_ref") problems.push(`${id} ref is unknown or a verse in the range is missing`);
  else if (check === "mismatch" && how === "exact") problems.push(`${id} text does not equal the referenced verses`);
  else if (check === "mismatch") problems.push(`${id} scripture text is not an exact substring of the canonical KJV`);
}

function parseSplit(value: unknown): { scripture: number; shakespeare: number } | undefined {
  if (typeof value !== "string") return undefined;
  const compact = value.trim().match(/^(\d+)\s*-\s*(\d+)$/);
  if (compact) return { scripture: Number(compact[1]), shakespeare: Number(compact[2]) };
  const display = value.trim().match(/^(\d+)\s+scripture\s*,\s*(\d+)\s+shakespeare$/i);
  if (display) return { scripture: Number(display[1]), shakespeare: Number(display[2]) };
  return undefined;
}

function rejectTitle(text: string, kjv: Kjv, label: string, problems: string[]) {
  for (const title of Object.values(kjv.psalm_titles ?? {})) {
    if (title && text === title) problems.push(`${label} uses a psalm title as puzzle text`);
  }
}

export function validateContent(
  files: ModeFile[],
  options: { today: string; minDays: number; requirePool?: boolean },
): ValidatedContent {
  const problems: string[] = [];
  const warnings: string[] = [];
  let kjv: Kjv | undefined;
  let kjvStable = "";
  let shakespeare: string | undefined;
  const census: unknown[] = [];
  const characterRecords: unknown[] = [];
  const puzzlesByMode = new Map<Mode, unknown[]>();
  const scheduleByMode = new Map<Mode, unknown[]>();
  const seedIds = new Map<Mode, string[]>();

  for (const file of files) {
    const mode = parseMode(file.mode);
    if (!mode) {
      problems.push(`Unknown mode file ${String(file.mode)}`);
      continue;
    }
    if (file.kjv !== undefined) {
      const parsed = asKjv(file.kjv, problems);
      if (parsed) {
        const stamp = stable(parsed);
        if (kjv && stamp !== kjvStable) problems.push("Canonical KJV copies do not match");
        kjv = parsed;
        kjvStable = stamp;
      }
    }
    if (file.shakespeare !== undefined) {
      if (typeof file.shakespeare !== "string") problems.push("shakespeare text must be a string");
      else if (shakespeare !== undefined && shakespeare !== file.shakespeare) problems.push("Shakespeare copies do not match");
      else shakespeare = file.shakespeare;
    }
    if (file.census !== undefined) {
      if (!Array.isArray(file.census)) problems.push(`${mode} census must be an array`);
      else census.push(...file.census);
    }
    if (file.characters !== undefined) {
      if (!Array.isArray(file.characters)) problems.push(`${mode} characters must be an array`);
      else characterRecords.push(...file.characters);
    }
    if (!Array.isArray(file.puzzles)) problems.push(`${mode} puzzles must be an array`);
    else puzzlesByMode.set(mode, [...(puzzlesByMode.get(mode) ?? []), ...file.puzzles]);
    if (!Array.isArray(file.schedule)) problems.push(`${mode} schedule must be an array`);
    else scheduleByMode.set(mode, [...(scheduleByMode.get(mode) ?? []), ...file.schedule]);
    if (file.seed_ids !== undefined) {
      seedIds.set(mode, stringList(file.seed_ids, `${mode} seed_ids`, problems));
    }
  }

  if (!kjv) problems.push("Canonical KJV is missing from the encrypted content");
  const characters = new Map<string, CharacterDraft>();
  const censusStamp = new Map<string, string>();
  for (const raw of census) {
    if (!isObject(raw)) {
      problems.push("census entry is not an object");
      continue;
    }
    const id = typeof raw.id === "string" ? raw.id : "";
    const name = typeof raw.name === "string" ? raw.name : "";
    if (id && censusStamp.has(id)) {
      if (censusStamp.get(id) !== stable(raw)) problems.push(`Census id ${id} disagrees across content files`);
      continue;
    }
    if (id) censusStamp.set(id, stable(raw));
    if (!id || !name) {
      problems.push("census entry is missing id or name");
      continue;
    }
    const aliases = raw.aliases === undefined ? [] : stringList(raw.aliases, `${id} aliases`, problems);
    const label = censusLabel(raw);
    const firstRef = typeof raw.first_ref === "string" ? raw.first_ref : "";
    const fromRef = firstRef ? bookFromRef(firstRef) : undefined;
    if (firstRef && !fromRef) problems.push(`${id} first_ref does not start with a known book`);
    const fromBook = typeof raw.first_book === "string" ? findBook(raw.first_book) : undefined;
    const book = fromRef ?? fromBook;
    const testament = typeof raw.testament === "string" ? canonicalTestament(raw.testament) ?? book?.testament ?? null : book?.testament ?? null;
    if (!testament) problems.push(`${id} needs a testament or a first reference`);
    const gender = typeof raw.gender === "string" ? canonicalGender(raw.gender) : undefined;
    characters.set(id, {
      id,
      name,
      aliases,
      sameNameLabel: label,
      labelRef: censusLabelRef(raw),
      testament,
      firstBook: book?.name ?? null,
      roles: Array.isArray(raw.roles) ? stringList(raw.roles, `${id} roles`, problems) : null,
      tribe: typeof raw.tribe_or_nation === "string" ? raw.tribe_or_nation : null,
      era: typeof raw.era === "string" ? raw.era : null,
      gender: gender ?? null,
      classicSupportable: raw.classic_supportable_v2 !== false,
      disputed: raw.disputed === true,
    });
  }

  for (const raw of characterRecords) {
    if (!isObject(raw) || typeof raw.id !== "string") {
      problems.push("character record is missing id");
      continue;
    }
    const current = characters.get(raw.id);
    const base: CharacterDraft = current ?? {
      id: raw.id,
      name: typeof raw.name === "string" ? raw.name : raw.id,
      aliases: [],
      sameNameLabel: null,
      testament: null,
      firstBook: null,
      roles: null,
      tribe: null,
      era: null,
      gender: null,
      classicSupportable: false,
      disputed: false,
      labelRef: null,
    };
    if (typeof raw.name === "string") base.name = raw.name;
    if (Array.isArray(raw.aliases)) base.aliases = stringList(raw.aliases, `${raw.id} aliases`, problems);
    if ("label" in raw || "same_name_label" in raw) base.sameNameLabel = censusLabel(raw);
    if ("label_ref" in raw) base.labelRef = censusLabelRef(raw);
    if (typeof raw.testament === "string") base.testament = canonicalTestament(raw.testament) ?? base.testament;
    if (typeof raw.first_book === "string") base.firstBook = findBook(raw.first_book)?.name ?? raw.first_book;
    if (Array.isArray(raw.roles)) base.roles = stringList(raw.roles, `${raw.id} roles`, problems);
    if (typeof raw.tribe_or_nation === "string") base.tribe = raw.tribe_or_nation;
    if (typeof raw.era === "string") base.era = raw.era;
    if (typeof raw.gender === "string") base.gender = canonicalGender(raw.gender) ?? base.gender;
    if (raw.disputed === true) base.disputed = true;
    characters.set(raw.id, base);
  }

  const imported: ImportedPuzzle[] = [];
  const scheduled = new Map<Mode, ScheduleItem[]>();
  const answerIds = new Map<Mode, Set<string>>();
  for (const mode of MODES) answerIds.set(mode, new Set());

  for (const mode of MODES) {
    const rows = puzzlesByMode.get(mode) ?? [];
    for (const raw of rows) {
      const puzzle = readPuzzle(mode, raw, characters, kjv, shakespeare, problems);
      if (puzzle) imported.push(puzzle);
    }
    const scheduleRows = scheduleByMode.get(mode) ?? [];
    const items: ScheduleItem[] = [];
    for (const raw of scheduleRows) items.push(...readSchedule(mode, raw, problems));
    const seenDates = new Set<string>();
    for (const item of items) {
      if (seenDates.has(item.day)) problems.push(`Duplicate schedule date ${item.day} for ${mode}`);
      seenDates.add(item.day);
    }
    scheduled.set(mode, items);
  }

  const byId = new Map(imported.map((puzzle) => [puzzle.id, puzzle]));
  if (byId.size !== imported.length) problems.push("Duplicate puzzle ids");

  const numberByDay = new Map<string, number>();
  for (const mode of MODES) {
    const seeds = new Set(seedIds.get(mode) ?? []);
    for (const item of scheduled.get(mode) ?? []) {
      const puzzle = byId.get(item.puzzleId);
      if (!puzzle || puzzle.mode !== mode) {
        problems.push(`Schedule for ${mode} on ${item.day} points at missing puzzle ${item.puzzleId}`);
        continue;
      }
      if (puzzle.practiceSeed || seeds.has(puzzle.id)) {
        problems.push(`Practice seed ${puzzle.id} is on the daily schedule`);
      }
      puzzle.day = item.day;
      puzzle.puzzleNumber = puzzleNumberForDay(item.day);
      puzzle.lockedAt = item.lockedAt;
      const existing = numberByDay.get(item.day);
      if (existing !== undefined && existing !== puzzle.puzzleNumber) {
        problems.push(`Puzzle number for ${item.day} disagrees across modes`);
      }
      numberByDay.set(item.day, puzzle.puzzleNumber);
      if (mode === "classic" && puzzle.payload.kind === "classic") answerIds.get(mode)?.add(puzzle.payload.characterId);
      if (mode === "quote" && puzzle.payload.kind === "quote") answerIds.get(mode)?.add(puzzle.payload.speakerId);
      if (mode === "emoji" && puzzle.payload.kind === "emoji") answerIds.get(mode)?.add(puzzle.payload.characterId);
    }
    for (const puzzle of imported.filter((item) => item.mode === mode && item.practiceSeed)) {
      if (!seeds.has(puzzle.id)) problems.push(`Seed puzzle ${puzzle.id} is missing from seed_ids`);
    }
    for (const id of seeds) {
      const puzzle = byId.get(id);
      if (!puzzle || puzzle.mode !== mode || !puzzle.practiceSeed) {
        problems.push(`seed_ids lists ${id}, which is not a ${mode} practice seed`);
      }
    }
  }

  for (const puzzle of imported) {
    if (puzzle.practiceSeed && puzzle.day) problems.push(`${puzzle.id} is both a seed and scheduled`);
    if (puzzle.payload.kind === "classic") answerIds.get("classic")?.add(puzzle.payload.characterId);
    if (puzzle.payload.kind === "quote") answerIds.get("quote")?.add(puzzle.payload.speakerId);
    if (puzzle.payload.kind === "emoji") answerIds.get("emoji")?.add(puzzle.payload.characterId);
  }

  const guessSources: GuessSource[] = [...characters.values()].map((character) => ({
    id: character.id,
    name: character.name,
    aliases: character.aliases,
    sameNameLabel: character.sameNameLabel,
    testament: character.testament,
  }));
  let guessIds = new Set<string>();
  try {
    guessIds = new Set(buildCharacterGuessList(guessSources).map((entry) => entry.id));
  } catch (error) {
    if (error instanceof ContentError) problems.push(...error.problems);
    else throw error;
  }
  for (const mode of ["classic", "quote", "emoji"] as const) {
    for (const id of answerIds.get(mode) ?? []) {
      if (!guessIds.has(id)) problems.push(`${mode} answer ${id} is missing from the guess list`);
    }
  }

  problems.push(...characterScheduleProblems(scheduleUses(imported, characters), {
    requirePool: options.requirePool === true,
    eligibleClassic: eligibleClassic(characters),
  }));

  const horizon = Math.min(
    ...MODES.map((mode) => new Set((scheduled.get(mode) ?? []).filter((item) => item.day >= options.today).map((item) => item.day)).size),
  );
  if (horizon < 120) warnings.push(`Schedule horizon is ${horizon} days, under 120`);
  if (horizon < options.minDays) {
    problems.push(`Schedule horizon is ${horizon} days, under the minimum ${options.minDays}`);
  }
  warnProminence(imported, options.today, warnings);

  if (problems.length > 0) throw new ContentError(problems);
  return {
    puzzles: imported,
    characters: [...characters.values()].map(({ classicSupportable: _support, disputed: _disputed, labelRef: _labelRef, ...character }) => character),
    warnings,
  };
}

function censusLabel(raw: Record<string, unknown>): string | null {
  const value = "label" in raw ? raw.label : raw.same_name_label;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function censusLabelRef(raw: Record<string, unknown>): string | null {
  if (typeof raw.label_ref !== "string") return null;
  const trimmed = raw.label_ref.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function scheduleUses(puzzles: ImportedPuzzle[], characters: Map<string, CharacterDraft>): ScheduledCharacter[] {
  const uses: ScheduledCharacter[] = [];
  for (const puzzle of puzzles) {
    if (puzzle.payload.kind !== "classic" && puzzle.payload.kind !== "quote" && puzzle.payload.kind !== "emoji") continue;
    const characterId = puzzle.payload.kind === "quote" ? puzzle.payload.speakerId : puzzle.payload.characterId;
    const storedName = puzzle.payload.kind === "quote" ? puzzle.payload.speakerName : puzzle.payload.name;
    const character = characters.get(characterId);
    uses.push({
      puzzleId: puzzle.id,
      mode: puzzle.payload.kind,
      day: puzzle.day,
      identity: {
        id: character?.id ?? characterId,
        name: character?.name ?? storedName,
        aliases: character?.aliases ?? [],
        label: character?.sameNameLabel,
      },
    });
  }
  return uses;
}

function eligibleClassic(characters: Map<string, CharacterDraft>): Set<string> {
  const ids = new Set<string>();
  for (const character of characters.values()) {
    if (!character.classicSupportable || character.disputed) continue;
    if (!character.testament || !character.firstBook || !character.roles?.length || !character.tribe || !character.era || !character.gender) {
      continue;
    }
    const pool = poolCharacterFor({
      id: character.id,
      name: character.name,
      aliases: character.aliases,
      label: character.sameNameLabel,
    });
    if (pool) ids.add(pool.id);
  }
  return ids;
}

function readSchedule(mode: Mode, raw: unknown, problems: string[]): ScheduleItem[] {
  if (!isObject(raw)) {
    problems.push(`${mode} schedule row is not an object`);
    return [];
  }
  const rowMode = parseMode(typeof raw.game === "string" ? raw.game : mode);
  if (rowMode !== mode) problems.push(`Schedule row game ${String(raw.game)} does not match ${mode}`);
  const day = typeof raw.date_pt === "string" ? raw.date_pt : "";
  if (!isIsoDate(day)) problems.push(`${mode} schedule row has a bad date_pt`);
  const puzzleId = typeof raw.puzzle_id === "string" ? raw.puzzle_id : "";
  if (!puzzleId) problems.push(`${mode} schedule row is missing puzzle_id`);
  // Schedule test_puzzle_number / puzzle_number is not the published number.
  // DAY_ONE fixes that at import, so a missing or uneven file number does not reject the row.
  for (const field of ["picked_by", "checks", "change_log"]) {
    if (!(field in raw)) problems.push(`${mode} schedule row ${day || "?"} is missing ${field}`);
  }
  const locked = raw.locked_at;
  const lockedAt = locked === null || locked === undefined || locked === "" ? null : typeof locked === "string" ? locked : null;
  if (locked !== null && locked !== undefined && typeof locked !== "string") {
    problems.push(`${mode} schedule row ${day} has a bad locked_at`);
  }
  if (!isIsoDate(day) || !puzzleId) return [];
  return [{ mode, day, puzzleId, puzzleNumber: puzzleNumberForDay(day), lockedAt }];
}

function readPuzzle(
  mode: Mode,
  raw: unknown,
  characters: Map<string, CharacterDraft>,
  kjv: Kjv | undefined,
  shakespeare: string | undefined,
  problems: string[],
): ImportedPuzzle | undefined {
  if (!isObject(raw) || typeof raw.id !== "string") {
    problems.push(`${mode} puzzle is missing id`);
    return undefined;
  }
  const id = raw.id;
  const practiceSeed = raw.practice_seed === true;
  const puzzle =
    mode === "classic"
      ? readClassic(id, raw, practiceSeed, characters, problems)
      : mode === "quote"
        ? readQuote(id, raw, practiceSeed, characters, kjv, problems)
        : mode === "emoji"
          ? readEmoji(id, raw, practiceSeed, characters, problems)
          : mode === "verse"
            ? readVerse(id, raw, practiceSeed, kjv, problems)
            : readShakespeare(id, raw, practiceSeed, kjv, shakespeare, problems);
  if (!puzzle) return undefined;
  puzzle.prominence = typeof raw.prominence === "number" ? raw.prominence : null;
  return puzzle;
}

function readClassic(
  id: string,
  raw: Record<string, unknown>,
  practiceSeed: boolean,
  characters: Map<string, CharacterDraft>,
  problems: string[],
): ImportedPuzzle | undefined {
  const fields = ["character_id", "name", "aliases", "first_letter", "prominence", "traits", "description", "hint", "practice_seed", "source_batch"];
  for (const field of fields) if (!(field in raw)) problems.push(`${id} is missing ${field}`);
  const traits = isObject(raw.traits) ? raw.traits : undefined;
  if (!traits) problems.push(`${id} traits must be an object`);
  const traitFields = ["gender", "gender_ref", "testament", "first_book", "first_ref", "roles", "roles_refs", "tribe_or_nation", "tribe_ref", "tribe_kin_ref", "era", "era_ref"];
  if (traits) for (const field of traitFields) if (!(field in traits)) problems.push(`${id} traits missing ${field}`);
  const characterId = typeof raw.character_id === "string" ? raw.character_id : "";
  const name = typeof raw.name === "string" ? raw.name : "";
  const character = characters.get(characterId);
  if (!character) problems.push(`${id} character ${characterId} is not on the guess list`);
  else if (character.name !== name) problems.push(`${id} name does not match census name ${character.name}`);
  if (character && !character.classicSupportable) problems.push(`${id} character is not classic-supportable`);
  if (character?.disputed || raw.disputed === true || traits?.disputed === true) {
    problems.push(`${id} has a disputed trait and is excluded from Classic`);
  }
  const roles = traits && Array.isArray(traits.roles) ? stringList(traits.roles, `${id} roles`, problems) : [];
  const canonicalRoles = roles.map((role) => canonicalRole(role));
  if (canonicalRoles.some((role) => !role)) problems.push(`${id} has a role outside the role list`);
  if (roles.some((role) => role.toLowerCase() === "family line") && roles.length > 1) {
    problems.push(`${id} uses Family line beside another role`);
  }
  const era = traits && typeof traits.era === "string" ? canonicalEra(traits.era) : undefined;
  if (traits && !era) problems.push(`${id} era is not one of the nine eras`);
  const testament = traits && typeof traits.testament === "string" ? canonicalTestament(traits.testament) : undefined;
  if (traits && !testament) problems.push(`${id} testament must be Old or New`);
  const gender = traits && typeof traits.gender === "string" ? canonicalGender(traits.gender) : undefined;
  if (traits && !gender) problems.push(`${id} gender must be Male or Female`);
  const firstBook = traits && typeof traits.first_book === "string" ? findBook(traits.first_book) : undefined;
  if (traits && !firstBook) problems.push(`${id} first_book is not one of the 66 books`);
  const tribe = traits && typeof traits.tribe_or_nation === "string" ? traits.tribe_or_nation.trim() : "";
  if (traits && !tribe) problems.push(`${id} tribe_or_nation is empty`);
  for (const value of [tribe, era, ...(roles ?? [])]) {
    if (typeof value === "string" && /^(unknown|disputed)$/i.test(value)) problems.push(`${id} has an unknown or disputed trait`);
  }
  if (traits && isObject(traits.era_anchor)) {
    if (typeof traits.era_anchor.relative_id !== "string" || typeof traits.era_anchor.ref !== "string") {
      problems.push(`${id} era anchor needs relative_id and ref`);
    }
  }
  const firstLetter = typeof raw.first_letter === "string" ? raw.first_letter : "";
  if (name && firstLetter.toUpperCase() !== name.trim().charAt(0).toUpperCase()) {
    problems.push(`${id} first_letter does not match the name`);
  }
  const shown = displayNameOf(characterId, name, raw);
  const trivia = triviaLine(id, raw.trivia, [name, shown, ...(character?.aliases ?? [])], problems);
  if (!character || !traits || !era || !testament || !gender || !firstBook || canonicalRoles.some((role) => !role)) {
    return undefined;
  }
  character.roles = canonicalRoles.filter((role): role is string => Boolean(role));
  character.tribe = tribe;
  character.era = era;
  character.gender = gender;
  character.testament = testament;
  character.firstBook = firstBook.name;
  character.classicSupportable = true;
  return {
    id,
    mode: "classic",
    day: null,
    practiceSeed,
    puzzleNumber: null,
    lockedAt: null,
    payload: {
      kind: "classic",
      characterId,
      name,
      displayName: shown,
      firstLetter: name.trim().charAt(0),
      description: typeof raw.description === "string" ? raw.description : "",
      ...(trivia ? { trivia } : {}),
      reference: typeof traits.first_ref === "string" ? traits.first_ref : "",
      traits: {
        testament,
        firstBook: firstBook.name,
        roles: character.roles,
        tribe,
        era,
        gender,
      },
    },
  };
}

function checkWords(id: string, text: string, claimed: unknown, problems: string[]) {
  if (typeof claimed !== "number" || claimed !== wordCount(text)) {
    problems.push(`${id} word_count does not match the text`);
  }
}

function readQuote(
  id: string,
  raw: Record<string, unknown>,
  practiceSeed: boolean,
  characters: Map<string, CharacterDraft>,
  kjv: Kjv | undefined,
  problems: string[],
): ImportedPuzzle | undefined {
  for (const field of ["ref", "book", "chapter", "text", "word_count", "speaker_id", "speaker_name", "speaker_named_ref", "first_letter", "practice_seed"]) {
    if (!(field in raw)) problems.push(`${id} is missing ${field}`);
  }
  const text = typeof raw.text === "string" ? raw.text : "";
  const ref = typeof raw.ref === "string" ? raw.ref : "";
  const speakerId = typeof raw.speaker_id === "string" ? raw.speaker_id : "";
  const speakerName = typeof raw.speaker_name === "string" ? raw.speaker_name : "";
  const character = characters.get(speakerId);
  if (!character) problems.push(`${id} speaker ${speakerId} is not on the guess list`);
  else if (character.name !== speakerName) problems.push(`${id} speaker_name does not match the census`);
  noteScripture(id, text, kjv, ref, "substring", problems);
  if (kjv && text) rejectTitle(text, kjv, id, problems);
  if (raw.psalm_title) {
    if (raw.title_stripped !== true) problems.push(`${id} psalm title must be stripped`);
    if (typeof raw.psalm_title === "string" && text.includes(raw.psalm_title)) problems.push(`${id} text still contains the psalm title`);
  }
  checkWords(id, text, raw.word_count, problems);
  const book = typeof raw.book === "string" ? findBook(raw.book) : undefined;
  if (!book) problems.push(`${id} book is not one of the 66`);
  if (typeof raw.chapter !== "number") problems.push(`${id} chapter must be a number`);
  const firstLetter = typeof raw.first_letter === "string" ? raw.first_letter : "";
  if (speakerName && firstLetter.toUpperCase() !== speakerName.trim().charAt(0).toUpperCase()) {
    problems.push(`${id} first_letter does not match the speaker`);
  }
  const shown = displayNameOf(speakerId, speakerName, raw);
  if (book && (quoteSpeakerSharesBook(speakerName, book.name) || quoteSpeakerSharesBook(shown, book.name))) {
    problems.push(`${id} quote speaker shares the book name`);
  }
  if (!character || !book || typeof raw.chapter !== "number" || !text) return undefined;
  return {
    id,
    mode: "quote",
    day: null,
    practiceSeed,
    puzzleNumber: null,
    lockedAt: null,
    payload: {
      kind: "quote",
      text,
      book: book.name,
      chapter: raw.chapter,
      firstLetter: speakerName.trim().charAt(0),
      speakerId,
      speakerName,
      displayName: shown,
      ref,
    },
  };
}

function readEmoji(
  id: string,
  raw: Record<string, unknown>,
  practiceSeed: boolean,
  characters: Map<string, CharacterDraft>,
  problems: string[],
): ImportedPuzzle | undefined {
  for (const field of ["character_id", "name", "event_id", "event_ref", "event_summary", "emoji", "hint", "practice_seed"]) {
    if (!(field in raw)) problems.push(`${id} is missing ${field}`);
  }
  const characterId = typeof raw.character_id === "string" ? raw.character_id : "";
  const name = typeof raw.name === "string" ? raw.name : "";
  const character = characters.get(characterId);
  if (!character) problems.push(`${id} character ${characterId} is not on the guess list`);
  else if (character.name !== name) problems.push(`${id} name does not match the census`);
  const emojiRaw = Array.isArray(raw.emoji) ? raw.emoji : [];
  if (emojiRaw.length < 3 || emojiRaw.length > 5) problems.push(`${id} needs 3 to 5 emoji`);
  const emoji = emojiRaw.flatMap((item) => {
    if (!isObject(item) || typeof item.emoji !== "string" || typeof item.meaning !== "string") {
      problems.push(`${id} emoji entries need emoji and meaning`);
      return [];
    }
    return [{ emoji: item.emoji, meaning: item.meaning }];
  });
  if (typeof raw.hint !== "string" || !raw.hint.trim()) problems.push(`${id} hint is empty`);
  if (typeof raw.event_summary !== "string") problems.push(`${id} event_summary must be a string`);
  if (!character || emoji.length < 3) return undefined;
  return {
    id,
    mode: "emoji",
    day: null,
    practiceSeed,
    puzzleNumber: null,
    lockedAt: null,
    payload: {
      kind: "emoji",
      characterId,
      name,
      emoji,
      hint: typeof raw.hint === "string" ? raw.hint : "",
      eventRef: typeof raw.event_ref === "string" ? raw.event_ref : undefined,
    },
  };
}

function readVerse(
  id: string,
  raw: Record<string, unknown>,
  practiceSeed: boolean,
  kjv: Kjv | undefined,
  problems: string[],
): ImportedPuzzle | undefined {
  for (const field of ["ref", "book", "book_order", "testament", "section", "chapters_in_book", "text", "word_count", "flags", "practice_seed"]) {
    if (!(field in raw)) problems.push(`${id} is missing ${field}`);
  }
  const text = typeof raw.text === "string" ? raw.text : "";
  const ref = typeof raw.ref === "string" ? raw.ref : "";
  const book = typeof raw.book === "string" ? findBook(raw.book) : undefined;
  if (!book) problems.push(`${id} book is not one of the 66`);
  if (book && raw.book_order !== book.order) problems.push(`${id} book_order does not match the book table`);
  if (book && raw.chapters_in_book !== book.chapters) problems.push(`${id} chapters_in_book does not match the book table`);
  const testament = typeof raw.testament === "string" ? canonicalTestament(raw.testament) : undefined;
  if (book && testament && testament !== book.testament) problems.push(`${id} testament does not match the book`);
  if (book && raw.section !== book.section) problems.push(`${id} section does not match the book`);
  noteScripture(id, text, kjv, ref, "exact", problems);
  if (kjv && text) rejectTitle(text, kjv, id, problems);
  checkWords(id, text, raw.word_count, problems);
  const flags = isObject(raw.flags) ? raw.flags : undefined;
  if (!flags || typeof flags.self_naming !== "boolean" || typeof flags.genealogy_or_list !== "boolean" || typeof flags.needs_context !== "boolean") {
    problems.push(`${id} flags must include self_naming, genealogy_or_list, and needs_context`);
  }
  if (!book || !text) return undefined;
  return {
    id,
    mode: "verse",
    day: null,
    practiceSeed,
    puzzleNumber: null,
    lockedAt: null,
    payload: {
      kind: "verse",
      text,
      book: book.name,
      bookId: book.id,
      testament: book.testament,
      section: book.section,
      chapters: book.chapters,
      ref,
    },
  };
}

function readShakespeare(
  id: string,
  raw: Record<string, unknown>,
  practiceSeed: boolean,
  kjv: Kjv | undefined,
  shakespeare: string | undefined,
  problems: string[],
): ImportedPuzzle | undefined {
  for (const field of ["split", "practice_seed", "rounds"]) {
    if (!(field in raw)) problems.push(`${id} is missing ${field}`);
  }
  const roundsRaw = Array.isArray(raw.rounds) ? raw.rounds : [];
  if (roundsRaw.length !== 3) problems.push(`${id} must have exactly 3 rounds`);
  const rounds: Array<{ source: "scripture" | "shakespeare"; attribution: string; text: string }> = [];
  roundsRaw.forEach((item, index) => {
    if (!isObject(item)) {
      problems.push(`${id} round ${index + 1} is not an object`);
      return;
    }
    const source = item.source === "scripture" || item.source === "shakespeare" ? item.source : undefined;
    if (!source) problems.push(`${id} round ${index + 1} source must be scripture or shakespeare`);
    const text = typeof item.text === "string" ? item.text : "";
    const attribution = typeof item.attribution === "string" ? item.attribution : "";
    if (!text || !attribution) problems.push(`${id} round ${index + 1} needs text and attribution`);
    checkWords(`${id} round ${index + 1}`, text, item.word_count, problems);
    if (source === "scripture") {
      const check = scriptureAgainstRef(text, kjv, attribution, "substring");
      if (check === "unknown_ref") {
        problems.push(`${id} round ${index + 1} ref is unknown or a verse in the range is missing`);
      } else if (check === "mismatch") {
        problems.push(`${id} round ${index + 1} scripture text is not an exact substring of the canonical KJV`);
      }
    }
    if (source === "shakespeare") {
      if (!shakespeare || !shakespeare.includes(text)) {
        problems.push(`${id} round ${index + 1} is not an exact substring of Gutenberg #100`);
      }
      if (item.lines !== undefined && (typeof item.lines !== "number" || !Number.isInteger(item.lines) || item.lines < 0)) {
        problems.push(`${id} round ${index + 1} lines must be a line count`);
      }
    }
    if (item.round !== index + 1) problems.push(`${id} round numbers must be 1, 2, 3 in order`);
    if (source && text && attribution) rounds.push({ source, attribution, text });
  });
  const scriptureCount = rounds.filter((round) => round.source === "scripture").length;
  const bardCount = rounds.filter((round) => round.source === "shakespeare").length;
  if (rounds.length === 3 && (scriptureCount === 0 || bardCount === 0)) {
    problems.push(`${id} must include at least one scripture round and one Shakespeare round`);
  }
  const split = parseSplit(raw.split);
  if (!split) problems.push(`${id} split must look like "2 Scripture, 1 Shakespeare"`);
  else if (split.scripture !== scriptureCount || split.shakespeare !== bardCount) {
    problems.push(`${id} split does not match the rounds`);
  }
  if (rounds.length !== 3) return undefined;
  return {
    id,
    mode: "shakespeare",
    day: null,
    practiceSeed,
    puzzleNumber: null,
    lockedAt: null,
    payload: { kind: "shakespeare", rounds },
  };
}

function displayNameOf(id: string, censusName: string, raw: Record<string, unknown>): string {
  if (typeof raw.display_name === "string" && raw.display_name.trim()) return raw.display_name.trim();
  return playerFacingName(id, censusName);
}

function triviaLine(id: string, value: unknown, names: string[], problems: string[]): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    problems.push(`${id} trivia must be a string`);
    return undefined;
  }
  const line = value.trim();
  if (!line) return undefined;
  if (names.some((name) => mentionsAnswerName(line, name))) {
    problems.push(`${id} trivia names the answer`);
    return undefined;
  }
  // A line that gives away the Gender column is left off rather than failing the import.
  if (revealsGender(line)) return undefined;
  return line;
}

function warnProminence(puzzles: ImportedPuzzle[], today: string, warnings: string[]) {
  const classic = puzzles.filter((puzzle) => puzzle.mode === "classic" && puzzle.day && puzzle.day >= today && !puzzle.practiceSeed);
  if (classic.length < 10) return;
  const known = classic.filter((puzzle) => typeof puzzle.prominence === "number" && puzzle.prominence <= 2).length;
  const share = known / classic.length;
  if (share < 0.1 || share > 0.35) {
    warnings.push(`Classic well-known answers are ${known} of ${classic.length} scheduled days; the spread is about 1 day in 5`);
  }
}
