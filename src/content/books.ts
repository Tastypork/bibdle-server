export const SECTIONS = [
  "Law",
  "History",
  "Wisdom",
  "Prophets",
  "Gospels",
  "Acts and Epistles",
  "Revelation",
] as const;

export type Section = (typeof SECTIONS)[number];
export type Testament = "Old" | "New";

export type Book = {
  order: number;
  id: string;
  name: string;
  testament: Testament;
  section: Section;
  chapters: number;
  aliases: string[];
};

const EXTRA: Record<string, string[]> = {
  Genesis: ["Gen", "Ge"],
  Exodus: ["Ex", "Exod"],
  Leviticus: ["Lev"],
  Numbers: ["Num"],
  Deuteronomy: ["Deut", "Dt"],
  Joshua: ["Josh"],
  Judges: ["Judg"],
  Ruth: ["Ru"],
  "1 Samuel": ["I Samuel", "1 Sam", "1Sam", "First Samuel"],
  "2 Samuel": ["II Samuel", "2 Sam", "2Sam", "Second Samuel"],
  "1 Kings": ["I Kings", "1 Kgs", "1Kgs", "First Kings"],
  "2 Kings": ["II Kings", "2 Kgs", "2Kgs", "Second Kings"],
  "1 Chronicles": ["I Chronicles", "1 Chron", "1 Chr", "1Chr"],
  "2 Chronicles": ["II Chronicles", "2 Chron", "2 Chr", "2Chr"],
  Ezra: ["Ezr"],
  Nehemiah: ["Neh"],
  Esther: ["Esth", "Est"],
  Job: ["Jb"],
  Psalms: ["Psalm", "Ps", "Psa"],
  Proverbs: ["Prov", "Pr"],
  Ecclesiastes: ["Eccl", "Ecc"],
  "Song of Solomon": ["Song of Songs", "Canticles", "Song"],
  Isaiah: ["Isa"],
  Jeremiah: ["Jer"],
  Lamentations: ["Lam"],
  Ezekiel: ["Ezek"],
  Daniel: ["Dan"],
  Hosea: ["Hos"],
  Joel: ["Joe"],
  Amos: ["Am"],
  Obadiah: ["Obad"],
  Jonah: ["Jon"],
  Micah: ["Mic"],
  Nahum: ["Nah"],
  Habakkuk: ["Hab"],
  Zephaniah: ["Zeph"],
  Haggai: ["Hag"],
  Zechariah: ["Zech"],
  Malachi: ["Mal"],
  Matthew: ["Matt", "Mt"],
  Mark: ["Mk"],
  Luke: ["Lk"],
  John: ["Jn"],
  Acts: ["Ac"],
  Romans: ["Rom"],
  "1 Corinthians": ["I Corinthians", "1 Cor", "1Cor", "First Corinthians"],
  "2 Corinthians": ["II Corinthians", "2 Cor", "2Cor", "Second Corinthians"],
  Galatians: ["Gal"],
  Ephesians: ["Eph"],
  Philippians: ["Phil"],
  Colossians: ["Col"],
  "1 Thessalonians": ["I Thessalonians", "1 Thess", "1Thess", "First Thessalonians"],
  "2 Thessalonians": ["II Thessalonians", "2 Thess", "2Thess", "Second Thessalonians"],
  "1 Timothy": ["I Timothy", "1 Tim", "1Tim", "First Timothy"],
  "2 Timothy": ["II Timothy", "2 Tim", "2Tim", "Second Timothy"],
  Titus: ["Tit"],
  Philemon: ["Phlm", "Phm"],
  Hebrews: ["Heb"],
  James: ["Jas"],
  "1 Peter": ["I Peter", "1 Pet", "1Pet", "First Peter"],
  "2 Peter": ["II Peter", "2 Pet", "2Pet", "Second Peter"],
  "1 John": ["I John", "1 Jn", "1Jn", "First John"],
  "2 John": ["II John", "2 Jn", "2Jn", "Second John"],
  "3 John": ["III John", "3 Jn", "3Jn", "Third John"],
  Jude: ["Jud"],
  Revelation: ["Rev", "Apocalypse", "The Revelation"],
};

type Spec = [name: string, testament: Testament, section: Section, chapters: number];

const RAW: Spec[] = [
  ["Genesis", "Old", "Law", 50],
  ["Exodus", "Old", "Law", 40],
  ["Leviticus", "Old", "Law", 27],
  ["Numbers", "Old", "Law", 36],
  ["Deuteronomy", "Old", "Law", 34],
  ["Joshua", "Old", "History", 24],
  ["Judges", "Old", "History", 21],
  ["Ruth", "Old", "History", 4],
  ["1 Samuel", "Old", "History", 31],
  ["2 Samuel", "Old", "History", 24],
  ["1 Kings", "Old", "History", 22],
  ["2 Kings", "Old", "History", 25],
  ["1 Chronicles", "Old", "History", 29],
  ["2 Chronicles", "Old", "History", 36],
  ["Ezra", "Old", "History", 10],
  ["Nehemiah", "Old", "History", 13],
  ["Esther", "Old", "History", 10],
  ["Job", "Old", "Wisdom", 42],
  ["Psalms", "Old", "Wisdom", 150],
  ["Proverbs", "Old", "Wisdom", 31],
  ["Ecclesiastes", "Old", "Wisdom", 12],
  ["Song of Solomon", "Old", "Wisdom", 8],
  ["Isaiah", "Old", "Prophets", 66],
  ["Jeremiah", "Old", "Prophets", 52],
  ["Lamentations", "Old", "Prophets", 5],
  ["Ezekiel", "Old", "Prophets", 48],
  ["Daniel", "Old", "Prophets", 12],
  ["Hosea", "Old", "Prophets", 14],
  ["Joel", "Old", "Prophets", 3],
  ["Amos", "Old", "Prophets", 9],
  ["Obadiah", "Old", "Prophets", 1],
  ["Jonah", "Old", "Prophets", 4],
  ["Micah", "Old", "Prophets", 7],
  ["Nahum", "Old", "Prophets", 3],
  ["Habakkuk", "Old", "Prophets", 3],
  ["Zephaniah", "Old", "Prophets", 3],
  ["Haggai", "Old", "Prophets", 2],
  ["Zechariah", "Old", "Prophets", 14],
  ["Malachi", "Old", "Prophets", 4],
  ["Matthew", "New", "Gospels", 28],
  ["Mark", "New", "Gospels", 16],
  ["Luke", "New", "Gospels", 24],
  ["John", "New", "Gospels", 21],
  ["Acts", "New", "Acts and Epistles", 28],
  ["Romans", "New", "Acts and Epistles", 16],
  ["1 Corinthians", "New", "Acts and Epistles", 16],
  ["2 Corinthians", "New", "Acts and Epistles", 13],
  ["Galatians", "New", "Acts and Epistles", 6],
  ["Ephesians", "New", "Acts and Epistles", 6],
  ["Philippians", "New", "Acts and Epistles", 4],
  ["Colossians", "New", "Acts and Epistles", 4],
  ["1 Thessalonians", "New", "Acts and Epistles", 5],
  ["2 Thessalonians", "New", "Acts and Epistles", 3],
  ["1 Timothy", "New", "Acts and Epistles", 6],
  ["2 Timothy", "New", "Acts and Epistles", 4],
  ["Titus", "New", "Acts and Epistles", 3],
  ["Philemon", "New", "Acts and Epistles", 1],
  ["Hebrews", "New", "Acts and Epistles", 13],
  ["James", "New", "Acts and Epistles", 5],
  ["1 Peter", "New", "Acts and Epistles", 5],
  ["2 Peter", "New", "Acts and Epistles", 3],
  ["1 John", "New", "Acts and Epistles", 5],
  ["2 John", "New", "Acts and Epistles", 1],
  ["3 John", "New", "Acts and Epistles", 1],
  ["Jude", "New", "Acts and Epistles", 1],
  ["Revelation", "New", "Revelation", 22],
];

function slug(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-");
}

export function normalizeLookup(value: string): string {
  return value.toLowerCase().replace(/\./g, "").replace(/\s+/g, "");
}

export const BOOKS: Book[] = RAW.map((row, index) => ({
  order: index + 1,
  id: slug(row[0]),
  name: row[0],
  testament: row[1],
  section: row[2],
  chapters: row[3],
  aliases: EXTRA[row[0]] ?? [],
}));

const byKey = new Map<string, Book>();
for (const book of BOOKS) {
  for (const key of [book.id, book.name, ...book.aliases]) {
    byKey.set(normalizeLookup(key), book);
  }
}

export function findBook(value: string | null | undefined): Book | undefined {
  if (!value) return undefined;
  return byKey.get(normalizeLookup(value));
}

export function bookById(id: string): Book | undefined {
  return BOOKS.find((book) => book.id === id);
}

export function bookNames(): string[] {
  return BOOKS.map((book) => book.name);
}

/** "1 Samuel 3:4" or "Genesis 1:1-3" -> the book. */
export function bookFromRef(ref: string): Book | undefined {
  const match = ref.trim().match(/^(.*)\s+\d+:\d+/);
  if (!match) return undefined;
  return findBook(match[1]);
}

export type GuessBook = {
  id: string;
  name: string;
  aliases: string[];
  testament: Testament;
  section: Section;
  chapters: number;
  order: number;
};

export function bookGuessList(): GuessBook[] {
  return BOOKS.map((book) => ({
    id: book.id,
    name: book.name,
    aliases: book.aliases,
    testament: book.testament,
    section: book.section,
    chapters: book.chapters,
    order: book.order,
  }));
}
