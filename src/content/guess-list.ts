import { ContentError } from "../errors.ts";
import { bookGuessList, type GuessBook } from "./books.ts";
import { createHash } from "node:crypto";

export type GuessCharacter = {
  id: string;
  name: string;
  same_name_label?: string;
  aliases: string[];
  testament: string;
};

const ALLOWED = new Set(["id", "name", "same_name_label", "aliases", "testament"]);

export function normalizeAlias(value: string): string {
  return value.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
}

/** Shared-name groups: lowercase letters and digits only. */
export function normalizeSharedKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export type GuessSource = {
  id: string;
  name: string;
  aliases: string[];
  sameNameLabel: string | null;
  testament: string | null;
};

function withDivine(entries: GuessSource[]): GuessSource[] {
  const next = [...entries];
  const has = (id: string, name: string) =>
    next.some((entry) => entry.id === id || normalizeAlias(entry.name) === normalizeAlias(name));
  if (!has("god", "God")) {
    next.push({ id: "god", name: "God", aliases: [], sameNameLabel: null, testament: "Old" });
  }
  if (!has("holy-ghost", "Holy Ghost")) {
    next.push({
      id: "holy-ghost",
      name: "Holy Ghost",
      aliases: ["Holy Spirit"],
      sameNameLabel: null,
      testament: "New",
    });
  }
  return next;
}

export function sharedAliasProblems(entries: GuessCharacter[]): string[] {
  const owners = new Map<string, Set<string>>();
  const claim = (key: string, id: string) => {
    const normalized = normalizeSharedKey(key);
    if (!normalized) return;
    const set = owners.get(normalized) ?? new Set<string>();
    set.add(id);
    owners.set(normalized, set);
  };
  for (const entry of entries) {
    claim(entry.name, entry.id);
    for (const alias of entry.aliases) claim(alias, entry.id);
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const problems: string[] = [];
  for (const ids of owners.values()) {
    if (ids.size < 2) continue;
    const members = [...ids].map((id) => byId.get(id)).filter((entry): entry is GuessCharacter => Boolean(entry));
    const missing = members.filter((entry) => !entry.same_name_label);
    if (missing.length > 0) {
      problems.push(`Shared name needs a same-name label on ${missing.map((entry) => entry.id).join(", ")}`);
    }
    const byLabel = new Map<string, string[]>();
    for (const entry of members) {
      if (!entry.same_name_label) continue;
      const group = byLabel.get(entry.same_name_label) ?? [];
      group.push(entry.id);
      byLabel.set(entry.same_name_label, group);
    }
    for (const group of byLabel.values()) {
      if (group.length > 1) problems.push(`Shared label is not unique on ${group.join(", ")}`);
    }
  }
  return [...new Set(problems)];
}

export function buildCharacterGuessList(sources: GuessSource[]): GuessCharacter[] {
  const list: GuessCharacter[] = [];
  for (const source of withDivine(sources)) {
    if (!source.testament) {
      throw new ContentError([`${source.id} is missing a testament for the guess list`]);
    }
    const entry: GuessCharacter = {
      id: source.id,
      name: source.name,
      aliases: source.aliases,
      testament: source.testament,
    };
    if (source.sameNameLabel) entry.same_name_label = source.sameNameLabel;
    for (const key of Object.keys(entry)) {
      if (!ALLOWED.has(key)) {
        throw new ContentError([`Guess list field is not allowed: ${key}`]);
      }
    }
    list.push(entry);
  }
  const problems = sharedAliasProblems(list);
  if (problems.length > 0) throw new ContentError(problems);
  list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return list;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

export function contentHashOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function bookList(): GuessBook[] {
  return bookGuessList();
}
