import { POOL_CHARACTERS } from "./pool-data.ts";

export type PoolCharacter = {
  id: string;
  name: string;
  aliases: readonly string[];
  testament: "Old" | "New";
};

export type PublicCharacter = {
  id: string;
  name: string;
  aliases: string[];
  testament: "Old" | "New";
};

/** A census or puzzle character. Identity is the person, not the id string. */
export type IdentityInput = {
  id: string;
  name: string;
  aliases?: readonly string[];
  label?: string | null;
};

export type ScheduledCharacter = {
  puzzleId: string;
  mode: "classic" | "quote" | "emoji";
  day: string | null;
  identity: IdentityInput;
};

const POOL: readonly PoolCharacter[] = POOL_CHARACTERS;
const byId = new Map(POOL.map((character) => [character.id, character]));

/**
 * Census ids whose stored name is the bare shared name. The id is the person.
 * These are the identities already used for trivia. They are not puzzle answers.
 */
const CENSUS_PERSON: Readonly<Record<string, string>> = {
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

for (const poolId of Object.values(CENSUS_PERSON)) {
  if (!byId.has(poolId)) throw new Error("A census identity does not match a pool id");
}

type Via = "id" | "name" | "alias" | "display";
type Claim = { id: string; via: Via };

const tokenIndex = new Map<string, Claim[]>();

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** KJV spelling that names the same pool character. */
function fold(token: string): string {
  return token.replace(/\belisabeth\b/g, "elizabeth");
}

function variants(value: string): string[] {
  const token = normalize(value);
  if (!token) return [];
  const folded = fold(token);
  return folded === token ? [token] : [token, folded];
}

function addToken(value: string, id: string, via: Via) {
  for (const token of variants(value)) {
    const list = tokenIndex.get(token) ?? [];
    if (!list.some((item) => item.id === id && item.via === via)) list.push({ id, via });
    tokenIndex.set(token, list);
  }
}

export function displayName(character: Pick<PoolCharacter, "id" | "name" | "aliases">): string {
  if (character.id === "joseph-of-nazareth") {
    const alias = character.aliases.find((item) => item === "Joseph the Carpenter");
    if (!alias) throw new Error("joseph-of-nazareth is missing its display name");
    return alias;
  }
  return character.name;
}

for (const character of POOL) {
  addToken(character.id.replaceAll("-", " "), character.id, "id");
  addToken(character.name, character.id, "name");
  for (const alias of character.aliases) addToken(alias, character.id, "alias");
  const shown = displayName(character);
  if (normalize(shown) !== normalize(character.name)) addToken(shown, character.id, "display");
}

const PUBLIC_CHARACTERS: PublicCharacter[] = POOL.map((character) => ({
  id: character.id,
  name: displayName(character),
  aliases: [...character.aliases],
  testament: character.testament,
})).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

if (new Set(PUBLIC_CHARACTERS.map((entry) => entry.name)).size !== PUBLIC_CHARACTERS.length) {
  throw new Error("character display names are not unique");
}

export function characterPool(): readonly PoolCharacter[] {
  return POOL;
}

/** Guess list shipped to the client: display name, aliases for records, testament. No labels or traits. */
export function publicCharacterGuessList(): PublicCharacter[] {
  return PUBLIC_CHARACTERS.map((entry) => ({ ...entry, aliases: [...entry.aliases] }));
}

export function poolById(id: string): PoolCharacter | undefined {
  return byId.get(id);
}

function apostleBasis(token: string): string | null {
  if (token.endsWith(" the apostle")) return token.slice(0, -" the apostle".length).trim();
  if (token.endsWith(" apostle")) return token.slice(0, -" apostle".length).trim();
  return null;
}

/** A one-word name that more than one pool person uses, or that begins another pool person's name. */
function sharedBareName(token: string): boolean {
  if (!token || token.includes(" ")) return false;
  const owners = new Set<string>();
  for (const character of POOL) {
    const labels = [character.name, displayName(character), ...character.aliases];
    for (const label of labels) {
      const norm = normalize(label);
      if (norm === token || norm.startsWith(`${token} `)) {
        owners.add(character.id);
        break;
      }
    }
  }
  return owners.size > 1;
}

/**
 * The pool character this record is, when the person is unambiguous.
 * A known census id wins over the bare stored name. A bare name that more than
 * one person uses stays unmapped.
 */
export function poolCharacterFor(input: IdentityInput): PoolCharacter | undefined {
  const recorded = CENSUS_PERSON[input.id.toLowerCase()];
  if (recorded) return byId.get(recorded);
  const exact = byId.get(input.id);
  if (exact) return exact;

  const parts = [input.name, ...(input.aliases ?? [])];
  if (input.label && input.label.trim()) {
    parts.push(input.label);
    parts.push(`${input.name} ${input.label}`);
  }
  parts.push(input.id.replaceAll("-", " "));

  type Hit = Claim & { length: number; token: string };
  const hits: Hit[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const token of variants(part)) {
      if (seen.has(token)) continue;
      seen.add(token);
      for (const claim of tokenIndex.get(token) ?? []) hits.push({ ...claim, length: token.length, token });
      const basis = apostleBasis(token);
      if (!basis) continue;
      for (const character of POOL) {
        if (normalize(character.name) === basis) hits.push({ id: character.id, via: "name", length: token.length, token });
      }
    }
  }
  if (hits.length === 0) return undefined;
  const best = Math.max(...hits.map((hit) => hit.length));
  const top = hits.filter((hit) => hit.length === best);
  const ids = [...new Set(top.map((hit) => hit.id))];
  if (ids.length !== 1) return undefined;
  const winner = ids[0];
  if (!winner) return undefined;
  const tokens = top.filter((hit) => hit.id === winner).map((hit) => hit.token);
  if (tokens.length > 0 && tokens.every((token) => sharedBareName(token))) return undefined;
  return byId.get(winner);
}

/** Name the player sees. Unmapped records keep the stored name. */
export function playerFacingName(id: string, storedName: string): string {
  const pool = poolById(id) ?? poolCharacterFor({ id, name: storedName, aliases: [] });
  return pool ? displayName(pool) : storedName;
}

function daysApart(start: string, end: string): number {
  const [startYear, startMonth, startDay] = start.split("-").map(Number);
  const [endYear, endMonth, endDay] = end.split("-").map(Number);
  const ms = Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay);
  return Math.round(ms / 86_400_000);
}

/**
 * Pool membership, the 7-day gap, same-day separation, and the Classic cycle.
 * A gap of 7 days is allowed. The same calendar day across Classic, Quote, and Emoji is not.
 */
export function characterScheduleProblems(
  uses: ScheduledCharacter[],
  options: { requirePool: boolean; eligibleClassic?: ReadonlySet<string> },
): string[] {
  const problems: string[] = [];
  const resolved = uses.map((use) => {
    const pool = poolCharacterFor(use.identity);
    return { ...use, key: pool?.id ?? use.identity.id, inPool: Boolean(pool) };
  });
  if (options.requirePool) {
    for (const use of resolved) {
      if (!use.inPool) problems.push(`${use.puzzleId} is outside the character pool`);
    }
  }

  const dated = resolved.filter((use): use is (typeof use) & { day: string } => use.day !== null);
  for (const mode of ["classic", "quote", "emoji"] as const) {
    const rows = dated
      .filter((use) => use.mode === mode)
      .sort((a, b) => a.day.localeCompare(b.day) || a.puzzleId.localeCompare(b.puzzleId));
    const last = new Map<string, string>();
    for (const use of rows) {
      const previous = last.get(use.key);
      if (previous) {
        const apart = daysApart(previous, use.day);
        if (apart > 0 && apart < 7) problems.push(`${use.puzzleId} repeats a character within 7 days`);
      }
      last.set(use.key, use.day);
    }
  }

  const byDay = new Map<string, Set<string>>();
  for (const use of dated) {
    const keys = byDay.get(use.day) ?? new Set<string>();
    if (keys.has(use.key)) problems.push(`${use.puzzleId} shares a character with another game on the same day`);
    else keys.add(use.key);
    byDay.set(use.day, keys);
  }

  const eligible = options.eligibleClassic ?? new Set<string>();
  if (eligible.size > 0) {
    const classic = dated
      .filter((use) => use.mode === "classic" && use.inPool)
      .sort((a, b) => a.day.localeCompare(b.day) || a.puzzleId.localeCompare(b.puzzleId));
    const cycle = new Set<string>();
    for (const use of classic) {
      if (cycle.has(use.key)) {
        const unfinished = [...eligible].some((id) => !cycle.has(id));
        if (unfinished) problems.push(`${use.puzzleId} repeats before the classic cycle has used every eligible character`);
        cycle.clear();
      }
      cycle.add(use.key);
    }
  }
  return problems;
}
