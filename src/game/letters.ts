function isLetter(char: string): boolean {
  return /^\p{L}$/u.test(char);
}

/** First letter of a display name, keeping the name's own case. */
export function firstLetterOf(name: string): string {
  for (const char of name) {
    if (isLetter(char)) return char;
  }
  return "";
}

/**
 * The first `count` letters of a name and nothing else, so the hint does not give away the
 * name's length. The last letter is never revealed.
 */
export function leadingLetters(name: string, count: number): string {
  const letters = [...name].filter(isLetter);
  return letters.slice(0, Math.min(Math.max(0, count), letters.length - 1)).join("");
}

/**
 * Display name with unrevealed letters replaced by `_`.
 * Spaces and punctuation stay. The last letter is never revealed.
 * `revealCount` counts eligible letters from the left. Extra counts add nothing.
 */
export function letterMask(name: string, revealCount: number): string {
  const chars = [...name];
  const letterIndexes: number[] = [];
  for (let index = 0; index < chars.length; index += 1) {
    if (isLetter(chars[index] ?? "")) letterIndexes.push(index);
  }
  const last = letterIndexes.at(-1);
  const eligible = last === undefined ? [] : letterIndexes.slice(0, -1);
  const shown = new Set(eligible.slice(0, Math.max(0, revealCount)));
  return chars
    .map((char, index) => {
      if (!isLetter(char)) return char;
      if (shown.has(index)) return char;
      return "_";
    })
    .join("");
}
