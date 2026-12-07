import { findBook } from "../content/books.ts";
import { eraIndex, isIsraelite } from "./traits.ts";
import type { ClassicTraits, TraitCharacter, TraitName } from "./types.ts";

type Tile = {
  trait: TraitName;
  value: string;
  color: "green" | "yellow" | "gray";
  arrow?: "up" | "down";
  not_stated?: true;
};

function notStated(trait: Tile["trait"]): Tile {
  return { trait, value: "Not stated", color: "gray", not_stated: true };
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function testamentKey(value: string): string {
  const text = norm(value);
  if (text.startsWith("old")) return "old";
  if (text.startsWith("new")) return "new";
  return text;
}

function joinRoles(roles: string[] | null): string {
  if (!roles || roles.length === 0) return "None";
  return [...roles].sort((a, b) => a.localeCompare(b)).join(", ");
}

function testamentTile(answer: string | null, guess: string | null): Tile {
  if (!guess || !answer) return notStated("testament");
  const color = testamentKey(answer) === testamentKey(guess) ? "green" : "gray";
  return { trait: "testament", value: guess, color };
}

function bookTile(answerBook: string | null, guessBook: string | null): Tile {
  if (!guessBook || !answerBook) return notStated("book");
  const guess = findBook(guessBook);
  const answer = findBook(answerBook);
  if (!guess || !answer) return notStated("book");
  if (guess.id === answer.id) return { trait: "book", value: guess.name, color: "green" };
  if (guess.section === answer.section) return { trait: "book", value: guess.name, color: "yellow" };
  return { trait: "book", value: guess.name, color: "gray" };
}

function roleTile(answerRoles: string[] | null, guessRoles: string[] | null): Tile {
  if (!guessRoles || !answerRoles) return notStated("role");
  const guess = new Set(guessRoles.map(norm));
  const answer = new Set(answerRoles.map(norm));
  const value = joinRoles(guessRoles);
  const same = guess.size === answer.size && [...guess].every((role) => answer.has(role));
  if (same) return { trait: "role", value, color: "green" };
  if ([...guess].some((role) => answer.has(role))) return { trait: "role", value, color: "yellow" };
  return { trait: "role", value, color: "gray" };
}

function peopleTile(answerTribe: string | null, guessTribe: string | null): Tile {
  if (!guessTribe || !answerTribe) return notStated("people");
  if (norm(answerTribe) === norm(guessTribe)) {
    return { trait: "people", value: guessTribe, color: "green" };
  }
  if (isIsraelite(answerTribe) && isIsraelite(guessTribe)) {
    return { trait: "people", value: guessTribe, color: "yellow" };
  }
  return { trait: "people", value: guessTribe, color: "gray" };
}

function eraTile(answerEra: string | null, guessEra: string | null): Tile {
  if (!guessEra || !answerEra) return notStated("era");
  const guessIndex = eraIndex(guessEra);
  const answerIndex = eraIndex(answerEra);
  if (guessIndex < 0 || answerIndex < 0) return notStated("era");
  if (guessIndex === answerIndex) return { trait: "era", value: guessEra, color: "green" };
  // Up means the answer lived earlier in the nine-era order.
  const arrow = answerIndex < guessIndex ? "up" : "down";
  const color = Math.abs(answerIndex - guessIndex) === 1 ? "yellow" : "gray";
  return { trait: "era", value: guessEra, color, arrow };
}

function genderTile(answerGender: string | null, guessGender: string | null): Tile {
  if (!guessGender || !answerGender) return notStated("gender");
  const color = norm(answerGender) === norm(guessGender) ? "green" : "gray";
  return { trait: "gender", value: guessGender, color };
}

export function classicTiles(answer: ClassicTraits, guess: TraitCharacter, samePerson: boolean): Tile[] {
  if (samePerson) {
    return [
      { trait: "testament", value: answer.testament, color: "green" },
      { trait: "book", value: findBook(answer.firstBook)?.name ?? answer.firstBook, color: "green" },
      { trait: "role", value: joinRoles(answer.roles), color: "green" },
      { trait: "people", value: answer.tribe, color: "green" },
      { trait: "era", value: answer.era, color: "green" },
      { trait: "gender", value: answer.gender, color: "green" },
    ];
  }
  return [
    testamentTile(answer.testament, guess.testament),
    bookTile(answer.firstBook, guess.firstBook),
    roleTile(answer.roles, guess.roles),
    peopleTile(answer.tribe, guess.tribe),
    eraTile(answer.era, guess.era),
    genderTile(answer.gender, guess.gender),
  ];
}

export function verseTile(answerBookId: string, guessBookId: string): {
  correct: boolean;
  value: string;
  color: "green" | "yellow" | "white" | "gray";
  arrow?: "up" | "down";
} {
  const answer = findBook(answerBookId);
  const guess = findBook(guessBookId);
  if (!answer || !guess) {
    return { correct: false, value: guessBookId, color: "gray" };
  }
  if (answer.id === guess.id) return { correct: true, value: guess.name, color: "green" };
  const color = answer.section === guess.section ? "yellow" : answer.testament === guess.testament ? "white" : "gray";
  const arrow = answer.order < guess.order ? "up" : "down";
  return { correct: false, value: guess.name, color, arrow };
}
