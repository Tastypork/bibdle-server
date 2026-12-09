import { poolById, poolCharacterFor, type IdentityInput } from "../content/character-pool.ts";
import type { Sql } from "../db.ts";
import type { TraitCharacter } from "./types.ts";

export type RosterRow = IdentityInput & {
  testament: string | null;
  firstBook: string | null;
  roles: string[] | null;
  tribe: string | null;
  era: string | null;
  gender: string | null;
};

function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    try {
      return asStrings(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

export async function loadRoster(db: Sql): Promise<RosterRow[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    aliases: unknown;
    same_name_label: string | null;
    testament: string | null;
    first_book: string | null;
    roles: unknown;
    tribe_or_nation: string | null;
    era: string | null;
    gender: string | null;
  }>(
    `SELECT id, name, aliases, same_name_label, testament, first_book, roles, tribe_or_nation, era, gender
     FROM characters`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    aliases: asStrings(row.aliases),
    label: row.same_name_label,
    testament: row.testament,
    firstBook: row.first_book,
    roles: row.roles == null ? null : asStrings(row.roles),
    tribe: row.tribe_or_nation,
    era: row.era,
    gender: row.gender,
  }));
}

function toTrait(row: RosterRow): TraitCharacter {
  return {
    id: row.id,
    testament: row.testament,
    firstBook: row.firstBook,
    roles: row.roles,
    tribe: row.tribe,
    era: row.era,
    gender: row.gender,
  };
}

function blank(id: string): TraitCharacter {
  return { id, testament: null, firstBook: null, roles: null, tribe: null, era: null, gender: null };
}

function filled(row: RosterRow): boolean {
  return Boolean(row.testament && row.firstBook && row.roles && row.roles.length > 0 && row.tribe && row.era && row.gender);
}

/** Maps a guess-list id or a census id to one person key. */
export function personKey(roster: RosterRow[]): (id: string) => string {
  const byId = new Map(roster.map((row) => [row.id, row]));
  return (id: string) => {
    if (poolById(id)) return id;
    const row = byId.get(id);
    if (!row) return id;
    return poolCharacterFor(row)?.id ?? id;
  };
}

/** Traits for the ids the player submitted. A pool id with no single census row still counts as a guess. */
export function traitMap(roster: RosterRow[], ids: string[]): Map<string, TraitCharacter> {
  const byId = new Map(roster.map((row) => [row.id, row]));
  const map = new Map<string, TraitCharacter>();
  for (const id of ids) {
    if (!id || map.has(id)) continue;
    const direct = byId.get(id);
    if (direct) {
      map.set(id, toTrait(direct));
      continue;
    }
    const pool = poolById(id);
    if (!pool) continue;
    const matches = roster.filter((row) => poolCharacterFor(row)?.id === pool.id);
    if (matches.length === 1) {
      map.set(id, toTrait(matches[0]));
      continue;
    }
    const named = matches.filter((row) => row.name.trim().toLowerCase() === pool.name.trim().toLowerCase());
    if (named.length === 1) {
      map.set(id, toTrait(named[0]));
      continue;
    }
    const complete = matches.filter(filled);
    map.set(id, complete.length === 1 ? toTrait(complete[0]) : blank(id));
  }
  return map;
}
