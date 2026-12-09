const LEADING_NUMBER = /^(?:[1-3]|i{1,3}|first|second|third)\s+/i;

function sameName(left: string, right: string): boolean {
  return left.localeCompare(right, "en", { sensitivity: "accent" }) === 0;
}

function nameWords(value: string): string[] {
  return value
    .trim()
    .split(/[\s-]+/)
    .map((word) => word.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, ""))
    .filter((word) => word.length > 0);
}

/**
 * v0.9.22: a Quote speaker cannot share the book's name, or one word of it,
 * once a leading number is dropped. The book hint still appears before the
 * game ends.
 */
export function quoteSpeakerSharesBook(speakerName: string, bookName: string): boolean {
  const book = bookName.trim().replace(LEADING_NUMBER, "").trim();
  const speaker = speakerName.trim();
  if (!book || !speaker) return false;
  if (sameName(speaker, book)) return true;
  const bookWords = nameWords(book);
  const speakerWords = nameWords(speaker);
  if (speakerWords.some((word) => sameName(word, book))) return true;
  if (bookWords.some((word) => sameName(speaker, word))) return true;
  return false;
}
