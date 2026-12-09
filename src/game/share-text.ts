import { boxEmoji, MODE_LABEL, MODE_ORDER, type Mode } from "../modes.ts";
import type { Entry, TraitFeedback, TraitName } from "./types.ts";

// Angle brackets keep Discord from unfurling the link into an embed.
const LINK = "<https://bibdle.jdoc.cc>";
const CLASSIC_TRAITS: TraitName[] = ["testament", "book", "role", "people", "era", "gender"];

function eraGlyph(trait: TraitName, tile: TraitFeedback): string {
  const color = boxEmoji(tile.color);
  if (trait !== "era" || tile.color === "green" || !tile.arrow) return color;
  return `${color}${tile.arrow === "up" ? "⬆️" : "⬇️"}`;
}

function classicRow(entry: Entry): string {
  if (entry.feedback.type !== "classic") return "";
  const traits = entry.feedback.traits;
  return CLASSIC_TRAITS.map((trait) => eraGlyph(trait, traits[trait])).join("");
}

function mark(correct: boolean | undefined, wrong: string): string {
  return correct ? "🟩" : wrong;
}

function quoteRow(entries: Entry[]): string {
  return entries.map((entry) => mark(entry.feedback.correct, "⬛")).join("");
}

function verseRow(entries: Entry[]): string {
  return entries
    .map((entry) => {
      if (entry.feedback.type !== "verse") return "⬛";
      const color = boxEmoji(entry.feedback.color);
      if (entry.feedback.color === "green" || !entry.feedback.arrow) return color;
      return `${color}${entry.feedback.arrow === "up" ? "⬆️" : "⬇️"}`;
    })
    .join(" ");
}

function shakespeareRow(entries: Entry[]): string {
  return entries.map((entry) => mark(entry.feedback.correct, "🟥")).join("");
}

export function gameShareText(input: {
  mode: Mode;
  puzzleNumber: number | null;
  box: string;
  result: string;
  entries: Entry[];
}): string {
  const header = `Bibdle #${input.puzzleNumber ?? "?"} ${MODE_LABEL[input.mode]} ${boxEmoji(input.box)} ${input.result}`;
  let grid = "";
  if (input.mode === "classic") grid = input.entries.map(classicRow).join("\n");
  else if (input.mode === "verse") grid = verseRow(input.entries);
  else if (input.mode === "shakespeare") grid = shakespeareRow(input.entries);
  else grid = quoteRow(input.entries);
  return `${header}\n${grid}\n${LINK}`;
}

export function dayShareText(input: {
  puzzleNumber: number | null;
  boxes: Array<string | null>;
}): string {
  const row = MODE_ORDER.map((_, index) => boxEmoji(input.boxes[index] ?? "gray")).join("");
  return `Bibdle #${input.puzzleNumber ?? "?"}\n${row}\nClassic · Quote · Emoji · Verse · Scripture or Shakespeare\n${LINK}`;
}
