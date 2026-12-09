export const MODES = ["classic", "quote", "emoji", "verse", "shakespeare"] as const;
export type Mode = (typeof MODES)[number];

export const MODE_LABEL: Record<Mode, string> = {
  classic: "Classic",
  quote: "Quote",
  emoji: "Emoji",
  verse: "Verse",
  shakespeare: "Scripture or Shakespeare",
};

/** Short labels above the five result boxes. S/S is only this label. */
export const MODE_BOX_LABEL: Record<Mode, string> = {
  classic: "C",
  quote: "Q",
  emoji: "E",
  verse: "V",
  shakespeare: "S/S",
};

export const MODE_ORDER: Mode[] = [...MODES];

export type PublicMode = "classic" | "quote" | "emoji" | "verse" | "scripture-or-shakespeare";

export function publicMode(mode: Mode): PublicMode {
  return mode === "shakespeare" ? "scripture-or-shakespeare" : mode;
}

export function parseMode(value: string | undefined | null): Mode | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "sss" || normalized === "scripture" || normalized === "scripture-or-shakespeare") {
    return "shakespeare";
  }
  return (MODES as readonly string[]).includes(normalized) ? (normalized as Mode) : undefined;
}

export function maxGuesses(mode: Mode): number {
  return mode === "shakespeare" ? 3 : 6;
}

export type Box = "green" | "yellow" | "orange" | "red" | "gray";

export function boxEmoji(box: string): string {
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
