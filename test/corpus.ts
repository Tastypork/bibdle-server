import { findBook, bookNames } from "../src/content/books.ts";
import { importPlaintext } from "../src/content/import.ts";
import type { ModeFile } from "../src/content/validate.ts";
import { addDays, laDateString } from "../src/time.ts";
import type { Mode } from "../src/modes.ts";

export const VERSE = "FAKE-KJV alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima";
export const VERSE_TWO = "FAKE-KJV second papa quebec romeo sierra tango uniform victor whiskey xray yankee";
const LINES = ["FAKE-BARD alpha of the fixture play", "FAKE-BARD bravo of the fixture play"];
export const BARD = LINES.join("\n");
const SHAKESPEARE = `FAKE PROJECT GUTENBERG 100\n${BARD}\nEND FIXTURE\n`;

export const ANSWER_ID = "zedek-1";
export const ANSWER_NAME = "Zedek Fixture";

type Person = {
  id: string;
  name: string;
  aliases: string[];
  gender: "Male" | "Female";
  firstRef: string;
  firstBook: string;
  testament: "Old" | "New";
  roles: string[];
  tribe: string;
  era: string;
  prominence: number;
  supportable: boolean;
  label?: string;
  /** Where this fixture keeps Role, Tribe, and Era. Omitted means the census row leaves them empty. */
  traitsOn?: "nested" | "top" | "role-string";
};

/** Guess-list people who are not Classic answers. Traits live on the census row, not on a puzzle. */
export const OUT_OF_POOL = [
  { id: "dinah", name: "Dinah Fixture", gender: "Female" as const, firstBook: "Genesis", testament: "Old" as const, roles: ["Other"], tribe: "Hebrew", era: "Patriarchs", traitsOn: "nested" as const },
  { id: "jesus-1", name: "Jesus Fixture", gender: "Male" as const, firstBook: "Matthew", testament: "New" as const, roles: ["Messiah"], tribe: "Galilaean", era: "Life of Jesus", traitsOn: "nested" as const },
  { id: "jacob-1", name: "Jacob Fixture", gender: "Male" as const, firstBook: "Genesis", testament: "Old" as const, roles: ["Patriarch"], tribe: "Hebrew", era: "Patriarchs", traitsOn: "nested" as const },
  { id: "david", name: "David Fixture", gender: "Male" as const, firstBook: "Ruth", testament: "Old" as const, roles: ["King"], tribe: "Judah", era: "United kingdom", traitsOn: "nested" as const },
  { id: "aaron", name: "Aaron Fixture", gender: "Male" as const, firstBook: "Exodus", testament: "Old" as const, roles: ["Priest"], tribe: "Levi", era: "Exodus and wilderness", traitsOn: "top" as const },
  { id: "abraham", name: "Abraham Fixture", gender: "Male" as const, firstBook: "Genesis", testament: "Old" as const, roles: ["Patriarch"], tribe: "Hebrew", era: "Patriarchs", traitsOn: "nested" as const },
  { id: "solomon", name: "Solomon Fixture", gender: "Male" as const, firstBook: "2 Samuel", testament: "Old" as const, roles: ["King"], tribe: "Judah", era: "United kingdom", traitsOn: "nested" as const },
  { id: "saul", name: "Saul Fixture", gender: "Male" as const, firstBook: "1 Samuel", testament: "Old" as const, roles: ["King"], tribe: "Benjamin", era: "United kingdom", traitsOn: "role-string" as const },
];

const people: Person[] = [
  { id: ANSWER_ID, name: ANSWER_NAME, aliases: ["Zed"], gender: "Male", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: ["Prophet"], tribe: "Judah", era: "Patriarchs", prominence: 1, supportable: true },
  { id: "nilo-1", name: "Nilo Fixture", aliases: [], gender: "Male", firstRef: "Exodus 1:1", firstBook: "Exodus", testament: "Old", roles: ["Prophet"], tribe: "Levi", era: "Exodus and wilderness", prominence: 2, supportable: true },
  { id: "pim-1", name: "Pim Fixture", aliases: [], gender: "Female", firstRef: "Matthew 1:1", firstBook: "Matthew", testament: "New", roles: ["Apostle"], tribe: "Israelite, tribe not stated", era: "Life of Jesus", prominence: 3, supportable: true },
  { id: "heb-1", name: "Heb Fixture", aliases: [], gender: "Male", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: ["Prophet"], tribe: "Hebrew", era: "Patriarchs", prominence: 3, supportable: false },
  { id: "quo-1", name: "Quo Fixture", aliases: [], gender: "Male", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: [], tribe: "", era: "", prominence: 3, supportable: false },
  { id: "seedra-1", name: "Seedra Fixture", aliases: [], gender: "Male", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: ["Judge"], tribe: "Benjamin", era: "Conquest and judges", prominence: 3, supportable: true },
  { id: "poolia-1", name: "Poolia Fixture", aliases: [], gender: "Female", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: ["Mother"], tribe: "Judah", era: "Patriarchs", prominence: 3, supportable: true },
  { id: "ada-elder", name: "Ada", aliases: ["Adah"], gender: "Female", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: [], tribe: "", era: "", prominence: 3, supportable: false, label: "Ada, the elder" },
  { id: "ada-younger", name: "Ada", aliases: ["Adah"], gender: "Male", firstRef: "Genesis 1:1", firstBook: "Genesis", testament: "Old", roles: [], tribe: "", era: "", prominence: 3, supportable: false, label: "Ada, the younger" },
  { id: "abner-1", name: "Abner Fixture", aliases: [], gender: "Male", firstRef: "1 Samuel 1:1", firstBook: "1 Samuel", testament: "Old", roles: ["Warrior"], tribe: "Benjamin", era: "United kingdom", prominence: 2, supportable: true },
  ...OUT_OF_POOL.map((person) => ({
    id: person.id,
    name: person.name,
    aliases: [] as string[],
    gender: person.gender,
    firstRef: `${person.firstBook} 1:1`,
    firstBook: person.firstBook,
    testament: person.testament,
    roles: [...person.roles],
    tribe: person.tribe,
    era: person.era,
    prominence: 3,
    supportable: false,
    traitsOn: person.traitsOn,
  })),
];

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function censusOf(person: Person, unlabeled: boolean) {
  const row: Record<string, unknown> = {
    id: person.id,
    name: person.name,
    aliases: person.aliases,
    gender: person.gender,
    first_ref: person.firstRef,
    verse_count: 3,
    prominence: person.prominence,
    classic_supportable: person.supportable,
    unsupportable_fields: person.supportable ? [] : ["role"],
    note: "FAKE census note",
    tribe_basis: "stated",
    unsupportable_fields_v2: person.supportable ? [] : ["role"],
    classic_supportable_v2: person.supportable,
    ...(person.label && !unlabeled ? { label: person.label, label_ref: person.firstRef } : {}),
  };
  const traits = {
    gender: person.gender,
    testament: person.testament,
    first_book: person.firstBook,
    first_ref: person.firstRef,
    tribe_or_nation: person.tribe,
    era: person.era,
  };
  if (person.traitsOn === "nested") row.traits = { ...traits, roles: person.roles };
  if (person.traitsOn === "top") Object.assign(row, traits, { roles: person.roles });
  if (person.traitsOn === "role-string") row.traits = { ...traits, role: person.roles[0] };
  return row;
}

function classicPuzzle(id: string, person: Person, practiceSeed: boolean) {
  return {
    id,
    character_id: person.id,
    name: person.name,
    aliases: person.aliases,
    first_letter: person.name.trim().charAt(0),
    prominence: person.prominence,
    traits: {
      gender: person.gender,
      gender_ref: "Genesis 1:1",
      testament: person.testament,
      first_book: person.firstBook,
      first_ref: person.firstRef,
      roles: person.roles,
      roles_refs: person.roles.map(() => "Genesis 1:1"),
      tribe_or_nation: person.tribe,
      tribe_ref: "Genesis 1:1",
      tribe_kin_ref: null,
      era: person.era,
      era_ref: "Genesis 1:1",
    },
    description: "FAKE-DESCRIPTION-SENTINEL",
    hint: "FAKE hint that names nobody",
    practice_seed: practiceSeed,
    source_batch: "fake-m1",
  };
}

export type CorpusOptions = {
  today?: string;
  ahead?: number;
  unlabeledTwins?: boolean;
  scripture?: "ok" | "mismatch" | "apostrophe" | "psalm-title";
  scheduleSeed?: boolean;
  disputedClassic?: boolean;
  /** Classic answer scheduled for today. Defaults to the Zedek fixture. */
  classicToday?: string;
};

export function buildCorpus(options: CorpusOptions = {}): { today: string; files: ModeFile[] } {
  const today = options.today ?? laDateString(new Date());
  const ahead = options.ahead ?? 40;
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  const dates = [yesterday, ...Array.from({ length: ahead }, (_, index) => addDays(today, index))];
  const genesis = findBook("Genesis");
  const exodus = findBook("Exodus");
  const matthew = findBook("Matthew");
  if (!genesis || !exodus || !matthew) throw new Error("book table is missing a fixture book");
  const byId = new Map(
    people.map((person) => [person.id, { ...person, aliases: [...person.aliases], roles: [...person.roles] }]),
  );
  if (options.disputedClassic) {
    const answer = byId.get(ANSWER_ID);
    if (answer) answer.supportable = false;
  }
  const curly = VERSE.replace("alpha", "don\u2019t");
  const straight = VERSE.replace("alpha", "don't");
  const verseOne = options.scripture === "apostrophe" ? curly : VERSE;
  const quoteText = options.scripture === "apostrophe" ? straight : options.scripture === "mismatch" ? "NOT IN THE CANONICAL TEXT AT ALL" : VERSE;
  const psalmVerse = options.scripture === "psalm-title" ? `FAKE PSALM TITLE. ${VERSE}` : VERSE;
  const kjv = {
    edition: "FAKE-KJV-FIXTURE",
    books: bookNames(),
    verses: {
      "Genesis 1:1": verseOne,
      "Genesis 1:2": VERSE_TWO,
      "Exodus 1:1": "FAKE-KJV exodus line for the fixture only alpha bravo",
      "Matthew 1:1": "FAKE-KJV matthew line for the fixture only alpha bravo",
      "Psalm 1:1": psalmVerse,
    },
    psalm_titles: { "Psalm 1": "FAKE PSALM TITLE." },
  };
  const census = [...byId.values()].map((person) => censusOf(person, options.unlabeledTwins === true));
  const characters = [
    {
      id: "heb-1",
      name: "Heb Fixture",
      aliases: [],
      gender: "Male",
      testament: "Old",
      first_book: "Genesis",
      roles: ["Prophet"],
      tribe_or_nation: "Hebrew",
      era: "Patriarchs",
    },
  ];
  const modes: Mode[] = ["classic", "quote", "emoji", "verse", "shakespeare"];
  const files: ModeFile[] = modes.map((mode) => {
    const puzzles: unknown[] = [];
    const schedule: unknown[] = [];
    dates.forEach((date, index) => {
      const id = `${mode}-${date}`;
      const number = 1000 + index;
      if (mode === "classic") {
        const todayId = date === today && options.classicToday ? options.classicToday : date === today ? ANSWER_ID : "";
        const person = todayId
          ? byId.get(todayId)!
          : date === yesterday
            ? byId.get("nilo-1")!
            : index % 5 === 0
              ? byId.get(ANSWER_ID)!
              : byId.get("pim-1")!;
        puzzles.push(classicPuzzle(id, person, false));
      } else if (mode === "quote") {
        puzzles.push({
          id, ref: "Genesis 1:1", book: "Genesis", chapter: 1, text: quoteText, word_count: words(quoteText),
          speaker_id: ANSWER_ID, speaker_name: ANSWER_NAME, speaker_named_ref: "Genesis 1:1", first_letter: "Z", practice_seed: false,
        });
      } else if (mode === "emoji") {
        puzzles.push({
          id, character_id: ANSWER_ID, name: ANSWER_NAME, event_id: `evt-${id}`, event_ref: "Genesis 1:1",
          event_summary: "FAKE-EVENT-SUMMARY-SENTINEL",
          emoji: [
            { emoji: "🌲", meaning: "FAKE-EMOJI-MEANING-SENTINEL tree" },
            { emoji: "🔥", meaning: "FAKE-EMOJI-MEANING-SENTINEL fire" },
            { emoji: "📜", meaning: "FAKE-EMOJI-MEANING-SENTINEL scroll" },
          ],
          hint: "FAKE-EMOJI-HINT-SENTINEL",
          practice_seed: false,
        });
      } else if (mode === "verse") {
        puzzles.push({
          id, ref: "Genesis 1:1", book: genesis.name, book_order: genesis.order, testament: "Old", section: genesis.section,
          chapters_in_book: genesis.chapters, text: verseOne, word_count: words(verseOne),
          flags: { self_naming: false, genealogy_or_list: false, needs_context: false }, practice_seed: false,
        });
      } else {
        puzzles.push({
          id, split: "2-1", practice_seed: false,
          rounds: [
            { round: 1, source: "scripture", attribution: "Genesis 1:1", text: verseOne, word_count: words(verseOne) },
            { round: 2, source: "scripture", attribution: "Genesis 1:2", text: VERSE_TWO, word_count: words(VERSE_TWO) },
            { round: 3, source: "shakespeare", attribution: "FAKE Play", text: BARD, word_count: words(BARD), lines: LINES.length, pg100_candidate: 1 },
          ],
        });
      }
      schedule.push({
        test_puzzle_number: number,
        date_pt: date,
        game: mode,
        puzzle_id: id,
        picked_by: "fixture",
        checks: ["fake"],
        locked_at: date === yesterday || date === tomorrow ? "2026-01-01T00:00:00.000Z" : null,
        change_log: [],
      });
    });
    const seedId = `seed-${mode}`;
    const poolId = `pool-${mode}`;
    const seedIds = [seedId];
    if (mode === "classic") {
      puzzles.push(classicPuzzle(seedId, byId.get("seedra-1")!, true));
      puzzles.push(classicPuzzle(poolId, byId.get("poolia-1")!, false));
      puzzles.push(classicPuzzle("seed-abner", byId.get("abner-1")!, true));
      seedIds.push("seed-abner");
    } else if (mode === "quote") {
      puzzles.push({ id: seedId, ref: "Genesis 1:2", book: "Genesis", chapter: 1, text: VERSE_TWO, word_count: words(VERSE_TWO), speaker_id: "nilo-1", speaker_name: "Nilo Fixture", speaker_named_ref: "Exodus 1:1", first_letter: "N", practice_seed: true });
      puzzles.push({ id: poolId, ref: "Genesis 1:2", book: "Genesis", chapter: 1, text: VERSE_TWO, word_count: words(VERSE_TWO), speaker_id: "pim-1", speaker_name: "Pim Fixture", speaker_named_ref: "Matthew 1:1", first_letter: "P", practice_seed: false });
    } else if (mode === "emoji") {
      for (const [id, seed] of [[seedId, true], [poolId, false]] as const) {
        puzzles.push({
          id, character_id: "nilo-1", name: "Nilo Fixture", event_id: `evt-${id}`, event_ref: "Exodus 1:1",
          event_summary: "FAKE-EVENT-SUMMARY-SENTINEL",
          emoji: [
            { emoji: "🌲", meaning: "FAKE tree" },
            { emoji: "🔥", meaning: "FAKE fire" },
            { emoji: "📜", meaning: "FAKE scroll" },
          ],
          hint: "FAKE hint", practice_seed: seed,
        });
      }
    } else if (mode === "verse") {
      for (const [id, seed] of [[seedId, true], [poolId, false]] as const) {
        puzzles.push({
          id, ref: "Exodus 1:1", book: exodus.name, book_order: exodus.order, testament: "Old", section: exodus.section,
          chapters_in_book: exodus.chapters, text: kjv.verses["Exodus 1:1"], word_count: words(kjv.verses["Exodus 1:1"]),
          flags: { self_naming: false, genealogy_or_list: false, needs_context: false }, practice_seed: seed,
        });
      }
    } else {
      const extra = (id: string, seed: boolean) => ({
        id, split: "2-1", practice_seed: seed,
        rounds: [
          { round: 1, source: "shakespeare", attribution: "FAKE Play", text: BARD, word_count: words(BARD), lines: LINES.length },
          { round: 2, source: "scripture", attribution: "Genesis 1:2", text: VERSE_TWO, word_count: words(VERSE_TWO) },
          { round: 3, source: "scripture", attribution: "Exodus 1:1", text: kjv.verses["Exodus 1:1"], word_count: words(kjv.verses["Exodus 1:1"]) },
        ],
      });
      puzzles.push(extra(seedId, true));
      puzzles.push(extra(poolId, false));
    }
    if (options.scheduleSeed && mode === "classic") {
      const todayPuzzle = puzzles.find((puzzle) => (puzzle as { id: string }).id === `classic-${today}`) as { practice_seed: boolean };
      todayPuzzle.practice_seed = true;
      seedIds.push(`classic-${today}`);
    }
    return {
      mode,
      puzzles,
      schedule,
      seed_ids: seedIds,
      census,
      characters,
      kjv,
      ...(mode === "shakespeare" ? { shakespeare: SHAKESPEARE } : {}),
    };
  });
  return { today, files };
}

export async function loadCorpus(options?: CorpusOptions) {
  const built = buildCorpus(options);
  await importPlaintext(built.files, { today: built.today, minDays: options?.ahead !== undefined && options.ahead < 30 ? options.ahead : 30 });
  return built;
}
