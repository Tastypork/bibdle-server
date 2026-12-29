import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { characterScheduleProblems, playerFacingName, poolCharacterFor, publicCharacterGuessList } from "../src/content/character-pool.ts";
import { buildCharacterGuessList } from "../src/content/guess-list.ts";
import { personKey, traitMap, type RosterRow } from "../src/game/roster.ts";
import { ContentError } from "../src/errors.ts";
import { classicTiles, verseTile } from "../src/game/feedback.ts";
import { applyGuess, presentGame } from "../src/game/engine.ts";
import {
  EMOJI_MISSED_LABEL,
  EMOJI_MISSED_TEXT,
  EMOJI_SOLVED_LABEL,
  EMOJI_SOLVED_POINTS,
  EMOJI_SOLVED_TEXT,
  MAX_DAILY_POINTS,
  boardBoxGlyph,
  resultColor,
  resultLabel,
  scoreGame,
} from "../src/game/scoring.ts";
import { dayShareText, gameShareText } from "../src/game/share-text.ts";
import { dailyStreak } from "../src/game/streaks.ts";
import type { ClassicPayload, Entry, TraitCharacter } from "../src/game/types.ts";
import { MODES, maxGuesses, type Mode } from "../src/modes.ts";
import { laDateString, laHour, laMidnightUtc, nextLaMidnightUtc } from "../src/time.ts";
import { RateLimiter } from "../src/rate-limit.ts";

const answer = {
  testament: "Old",
  firstBook: "Genesis",
  roles: ["Prophet"],
  tribe: "Judah",
  era: "Patriarchs",
  gender: "Male",
};

function trait(partial: Partial<TraitCharacter>): TraitCharacter {
  return {
    id: "guess",
    testament: "Old",
    firstBook: "Genesis",
    roles: ["Prophet"],
    tribe: "Judah",
    era: "Patriarchs",
    gender: "Male",
    ...partial,
  };
}

describe("Pacific time", () => {
  it("follows daylight saving for midnight", () => {
    assert.equal(laMidnightUtc("2026-01-16").toISOString(), "2026-01-16T08:00:00.000Z");
    assert.equal(laMidnightUtc("2026-07-16").toISOString(), "2026-07-16T07:00:00.000Z");
    assert.equal(laMidnightUtc("2026-03-08").toISOString(), "2026-03-08T08:00:00.000Z");
    assert.equal(laMidnightUtc("2026-03-09").toISOString(), "2026-03-09T07:00:00.000Z");
    assert.equal(laMidnightUtc("2026-11-01").toISOString(), "2026-11-01T07:00:00.000Z");
    assert.equal(laMidnightUtc("2026-11-02").toISOString(), "2026-11-02T08:00:00.000Z");
    assert.equal(laHour(new Date("2026-01-15T07:05:00Z")), 23);
    assert.equal(laHour(new Date("2026-01-15T08:05:00Z")), 0);
    assert.equal(laHour(new Date("2026-07-15T07:05:00Z")), 0);
    assert.equal(laHour(new Date("2026-07-15T08:05:00Z")), 1);
    const noon = new Date("2026-07-15T19:00:00Z");
    assert.equal(laDateString(noon), "2026-07-15");
    assert.equal(nextLaMidnightUtc(noon).toISOString(), "2026-07-16T07:00:00.000Z");
  });
});

describe("Classic tiles", () => {
  it("turns the era yellow one step away and keeps the arrow on every miss", () => {
    const tiles = classicTiles(answer, trait({ id: "nilo", firstBook: "Exodus", tribe: "Levi", era: "Exodus and wilderness" }), false);
    assert.equal(tiles.find((tile) => tile.trait === "book")?.color, "yellow");
    assert.equal(tiles.find((tile) => tile.trait === "people")?.color, "yellow");
    const era = tiles.find((tile) => tile.trait === "era");
    assert.equal(era?.color, "yellow");
    assert.equal(era?.arrow, "up");
    const far = classicTiles(answer, trait({ era: "Early church" }), false).find((tile) => tile.trait === "era");
    assert.equal(far?.color, "gray");
    assert.equal(far?.arrow, "up");
  });

  it("treats two Israelite values as a partial and Hebrew as a miss", () => {
    const partial = classicTiles(answer, trait({ tribe: "Israelite, tribe not stated" }), false);
    assert.equal(partial.find((tile) => tile.trait === "people")?.color, "yellow");
    const hebrew = classicTiles(answer, trait({ tribe: "Hebrew" }), false);
    assert.equal(hebrew.find((tile) => tile.trait === "people")?.color, "gray");
    const none = classicTiles({ ...answer, tribe: "None" }, trait({ tribe: "None" }), false);
    assert.equal(none.find((tile) => tile.trait === "people")?.color, "green");
  });

  it("uses a gray Not stated tile when the text does not settle a trait", () => {
    const tiles = classicTiles(answer, trait({ roles: null, tribe: null, era: null }), false);
    for (const traitName of ["role", "people", "era"] as const) {
      const tile = tiles.find((item) => item.trait === traitName);
      assert.equal(tile?.not_stated, true);
      assert.equal(tile?.color, "gray");
      assert.equal(tile?.arrow, undefined);
    }
  });
});

describe("scoring", () => {
  it("colors a solved guess 1 or 2 green, 3 or 4 yellow, 5 or 6 orange, and a miss red", () => {
    const solved = (mode: Mode, count: number) => {
      const entries: Entry[] = Array.from({ length: count }, (_, index) => ({
        index,
        guess: String(index),
        feedback: { type: "quote", correct: index === count - 1 },
      }));
      return scoreGame(mode, entries, false);
    };
    const expected = [
      [1, "green", 6],
      [2, "green", 5],
      [3, "yellow", 4],
      [4, "yellow", 3],
      [5, "orange", 2],
      [6, "orange", 1],
    ] as const;
    for (const mode of MODES) {
      if (mode === "shakespeare") {
        assert.equal(maxGuesses(mode), 3);
        continue;
      }
      if (mode === "emoji") {
        assert.equal(maxGuesses(mode), 6);
        continue;
      }
      assert.equal(maxGuesses(mode), 6);
      for (const [count, box, points] of expected) {
        assert.equal(resultColor(true, count, mode), box);
        assert.deepEqual(solved(mode, count), { status: "solved", box, points });
      }
      assert.equal(resultColor(false, 6, mode), "red");
      assert.equal(resultColor(true, 7, mode), "orange");
    }
    const missed: Entry[] = Array.from({ length: 6 }, (_, index) => ({
      index,
      guess: String(index),
      feedback: { type: "quote", correct: false },
    }));
    assert.deepEqual(scoreGame("quote", missed, false), { status: "missed", box: "red", points: 0 });
    assert.equal(scoreGame("quote", missed, false).box, resultColor(false, 6, "quote"));
    assert.deepEqual(scoreGame("quote", missed.slice(0, 2), true), { status: "missed", box: "red", points: 0 });
  });

  it("scores Emoji as pass or fail: any solve is green and 3 points, a miss is red and 0", () => {
    const emojiSolved = (count: number): Entry[] =>
      Array.from({ length: count }, (_, index) => ({
        index,
        guess: String(index),
        feedback: { type: "emoji", correct: index === count - 1 },
      }));
    const emojiMissed: Entry[] = Array.from({ length: 6 }, (_, index) => ({
      index,
      guess: String(index),
      feedback: { type: "emoji", correct: false },
    }));
    assert.equal(EMOJI_SOLVED_LABEL, "\u2713");
    assert.equal(EMOJI_MISSED_LABEL, "\u2717");
    for (const count of [1, 3, 6]) {
      const entries = emojiSolved(count);
      const outcome = scoreGame("emoji", entries, false);
      assert.equal(resultColor(true, count, "emoji"), "green");
      assert.deepEqual(outcome, { status: "solved", box: "green", points: EMOJI_SOLVED_POINTS });
      assert.equal(outcome.points, 3);
      assert.equal(resultLabel("emoji", outcome, entries), "✓");
      assert.equal(resultLabel("emoji", outcome, entries), EMOJI_SOLVED_LABEL);
    }
    const missed = scoreGame("emoji", emojiMissed, false);
    assert.equal(resultColor(false, 6, "emoji"), "red");
    assert.deepEqual(missed, { status: "missed", box: "red", points: 0 });
    assert.equal(resultLabel("emoji", missed, emojiMissed), "✗");
    assert.equal(resultLabel("emoji", missed, emojiMissed), EMOJI_MISSED_LABEL);
    const reset = scoreGame("emoji", emojiMissed.slice(0, 2), true);
    assert.deepEqual(reset, { status: "missed", box: "red", points: 0 });
    assert.equal(reset.box, resultColor(false, 2, "emoji"));
    assert.equal(resultLabel("emoji", reset, emojiMissed.slice(0, 2)), "✗");
    assert.equal(resultColor(true, 2, "emoji") === "yellow" || resultColor(true, 4, "emoji") === "yellow", false);
    assert.equal(resultColor(true, 5, "emoji") === "orange" || resultColor(true, 6, "emoji") === "orange", false);
    const open = scoreGame(
      "emoji",
      emojiSolved(2).map((entry) => ({ ...entry, feedback: { type: "emoji", correct: false } })),
      false,
    );
    assert.deepEqual(open, { status: "open", box: null, points: 0 });
    assert.equal(resultLabel("emoji", open, emojiMissed.slice(0, 2)), undefined);
    assert.equal(boardBoxGlyph("emoji", "green"), "✅");
    assert.equal(boardBoxGlyph("emoji", "red"), "❌");
    assert.equal(boardBoxGlyph("emoji", "gray"), "⬛");
    assert.equal(boardBoxGlyph("emoji", "yellow"), "⬛");
    assert.equal(boardBoxGlyph("classic", "green"), "🟩");
    assert.equal(EMOJI_SOLVED_TEXT, "✅");
    assert.equal(EMOJI_MISSED_TEXT, "❌");
    const firstGuess: Entry[] = [{ index: 0, guess: "0", feedback: { type: "quote", correct: true } }];
    const maxClassic = scoreGame("classic", firstGuess, false).points;
    const maxQuote = scoreGame("quote", firstGuess, false).points;
    const maxVerse = scoreGame("verse", firstGuess, false).points;
    const maxPassage = scoreGame(
      "shakespeare",
      [true, true, true].map((right, index) => ({
        index,
        guess: right ? "scripture" : "shakespeare",
        feedback: { type: "scripture-or-shakespeare" as const, correct: right, source: "scripture" as const },
      })),
      false,
    ).points;
    assert.equal(maxClassic + maxQuote + EMOJI_SOLVED_POINTS + maxVerse + maxPassage, MAX_DAILY_POINTS);
    assert.equal(MAX_DAILY_POINTS, 27);
  });

  it("colors scripture or shakespeare by rounds right: 3 green, 2 yellow, 1 orange, 0 red", () => {
    const rounds = (correct: boolean[]) =>
      correct.map((right, index) => ({
        index,
        guess: right ? "scripture" : "shakespeare",
        feedback: { type: "scripture-or-shakespeare" as const, correct: right, source: "scripture" as const },
      }));
    const right = (correct: boolean[]) => correct.filter(Boolean).length;
    assert.equal(resultColor(true, 3, "shakespeare"), "green");
    assert.equal(resultColor(true, 2, "shakespeare"), "yellow");
    assert.equal(resultColor(false, 1, "shakespeare"), "orange");
    assert.equal(resultColor(true, 0, "shakespeare"), "red");
    assert.deepEqual(scoreGame("shakespeare", rounds([true, true, true]), false), { status: "solved", box: "green", points: 6 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true, true, false]), false), { status: "solved", box: "yellow", points: 4 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true, false, false]), false), { status: "solved", box: "orange", points: 2 });
    assert.deepEqual(scoreGame("shakespeare", rounds([false, false, false]), false), { status: "solved", box: "red", points: 0 });
    assert.equal(scoreGame("shakespeare", rounds([true, false, false]), false).box, resultColor(true, right([true, false, false]), "shakespeare"));
    assert.deepEqual(scoreGame("shakespeare", rounds([true, true]), true), { status: "missed", box: "yellow", points: 4 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true]), true), { status: "missed", box: "orange", points: 2 });
    assert.deepEqual(scoreGame("shakespeare", rounds([false]), true), { status: "missed", box: "red", points: 0 });
    assert.equal(scoreGame("shakespeare", rounds([true]), true).box, resultColor(false, 1, "shakespeare"));
  });
});

describe("share text and streaks", () => {
  it("builds a spoiler-free classic grid", () => {
    const text = gameShareText({
      mode: "classic",
      puzzleNumber: 42,
      box: "yellow",
      result: "3/6",
      entries: [
        {
          index: 0,
          guess: "a",
          feedback: {
            type: "classic",
            traits: {
              testament: { value: "Old", color: "gray" },
              book: { value: "Exodus", color: "yellow" },
              role: { value: "Prophet", color: "yellow" },
              people: { value: "Levi", color: "gray" },
              era: { value: "Exodus and wilderness", color: "gray", arrow: "down" },
              gender: { value: "Male", color: "green" },
            },
          },
        },
      ],
    });
    assert.match(text, /^Bibdle #42 Classic 🟨 3\/6\n⬛🟨🟨⬛⬛⬇️🟩\n<https:\/\/bibdle\.jdoc\.cc>$/);
    assert.equal(text.includes("Zedek"), false);
  });

  it("spells out Scripture or Shakespeare on the day line", () => {
    const text = dayShareText({ puzzleNumber: 42, boxes: ["yellow", "orange", "green", "yellow", "gray"] });
    assert.equal(
      text,
      "Bibdle #42\n🟨🟧✅🟨⬛\nClassic · Quote · Emoji · Verse · Scripture or Shakespeare\n<https://bibdle.jdoc.cc>",
    );
    assert.equal(text.includes("S/S"), false);
    assert.equal(text.includes("S or S"), false);
  });

  it("keeps today's unfinished day from breaking a streak", () => {
    const streak = dailyStreak(
      [
        { day: "2026-07-13", mode: "classic", status: "solved", box: "green" },
        { day: "2026-07-14", mode: "classic", status: "solved", box: "yellow" },
      ],
      "2026-07-15",
    );
    assert.equal(streak.current, 2);
  });
});

describe("guess list", () => {
  it("fails when a shared alias has no label", () => {
    assert.throws(
      () =>
        buildCharacterGuessList([
          { id: "a", name: "Ada", aliases: ["Adah"], sameNameLabel: null, testament: "Old" },
          { id: "b", name: "Ada", aliases: ["Adah"], sameNameLabel: null, testament: "New" },
        ]),
      (error) => error instanceof ContentError && /same-name label/.test(error.message),
    );
  });

  it("treats punctuation as the same name and rejects a repeated label", () => {
    assert.throws(
      () =>
        buildCharacterGuessList([
          { id: "mary-a", name: "Mary.", aliases: [], sameNameLabel: "Mary, Genesis 1:1", testament: "Old" },
          { id: "mary-b", name: "Mary", aliases: [], sameNameLabel: null, testament: "New" },
        ]),
      (error) => error instanceof ContentError && /same-name label on mary-b/.test(error.message) && !error.message.includes("Mary"),
    );
    assert.throws(
      () =>
        buildCharacterGuessList([
          { id: "mary-a", name: "Mary", aliases: [], sameNameLabel: "Mary, Genesis 1:1", testament: "Old" },
          { id: "mary-b", name: "Mary", aliases: [], sameNameLabel: "Mary, Genesis 1:1", testament: "New" },
        ]),
      (error) => error instanceof ContentError && /not unique on mary-a, mary-b/.test(error.message),
    );
  });

  it("keeps census labels off the shipped fields except same_name_label", () => {
    const list = buildCharacterGuessList([
      { id: "a", name: "Ada", aliases: ["Adah"], sameNameLabel: "Ada, the elder", testament: "Old" },
      { id: "b", name: "Ada", aliases: ["Adah"], sameNameLabel: "Ada, the younger", testament: "New" },
    ]);
    const labeled = list.find((entry) => entry.id === "a");
    assert.equal(labeled?.same_name_label, "Ada, the elder");
    assert.equal(labeled !== undefined && "label" in labeled, false);
    assert.equal(list.some((entry) => entry.id === "god" || entry.id === "holy-ghost"), false);
    for (const entry of list) {
      assert.equal("label" in entry, false);
      assert.deepEqual(
        Object.keys(entry).filter((key) => !["id", "name", "same_name_label", "aliases", "testament"].includes(key)),
        [],
      );
    }
  });
});

describe("character pool", () => {
  it("ships 123 display names and no traits", () => {
    const list = publicCharacterGuessList();
    assert.equal(list.length, 123);
    assert.equal(list.find((entry) => entry.id === "joseph")?.name, "Joseph");
    assert.equal(list.find((entry) => entry.id === "joseph-of-nazareth")?.name, "Joseph the Carpenter");
    assert.equal(list.find((entry) => entry.id === "joseph-of-arimathea")?.name, "Joseph of Arimathea");
    assert.equal(new Set(list.map((entry) => entry.name)).size, 123);
    assert.equal(list.some((entry) => entry.id === "god" || entry.id === "holy-ghost"), false);
    for (const entry of list) {
      assert.deepEqual(Object.keys(entry).sort(), ["aliases", "id", "name", "testament"]);
      assert.equal("same_name_label" in entry, false);
    }
  });

  it("maps census ids and spellings onto one pool person", () => {
    assert.equal(poolCharacterFor({ id: "elisabeth-1", name: "Elisabeth", aliases: [] })?.id, "elizabeth");
    assert.equal(poolCharacterFor({ id: "zacharias-1", name: "Zacharias", aliases: [] })?.id, "zechariah-priest");
    assert.equal(poolCharacterFor({ id: "john-3", name: "John the Apostle", aliases: [] })?.id, "john-apostle");
    assert.equal(poolCharacterFor({ id: "philip-2", name: "Philip the Apostle", aliases: [] })?.id, "philip");
    assert.equal(poolCharacterFor({ id: "philip-evangelist", name: "Philip the Evangelist", aliases: [] })?.id, "philip-evangelist");
    assert.equal(poolCharacterFor({ id: "john-9", name: "John the Baptist", aliases: [] })?.id, "john-the-baptist");
    assert.equal(poolCharacterFor({ id: "john-1", name: "John", aliases: [] }), undefined);
    assert.equal(poolCharacterFor({ id: "saul-1", name: "Saul", aliases: [] }), undefined);
    assert.equal(poolCharacterFor({ id: "saul", name: "Saul", aliases: [] })?.id, "saul-king");
    assert.equal(playerFacingName("saul", "Saul"), "Saul");
    const saulRoster: RosterRow[] = [
      {
        id: "saul",
        name: "Saul",
        aliases: [],
        label: null,
        testament: "Old",
        firstBook: "1 Samuel",
        roles: ["King"],
        tribe: "Benjamin",
        era: "United kingdom",
        gender: "Male",
      },
    ];
    const saulKey = personKey(saulRoster);
    assert.equal(saulKey("saul"), "saul-king");
    assert.equal(saulKey("saul-king"), "saul-king");
    const saulGuess = applyGuess(
      {
        kind: "emoji",
        characterId: "saul",
        name: "Saul",
        emoji: [
          { emoji: "a", meaning: "one" },
          { emoji: "b", meaning: "two" },
          { emoji: "c", meaning: "three" },
        ],
        hint: "sentinel",
      },
      [],
      "saul-king",
      traitMap(saulRoster, ["saul-king"]),
      saulKey,
    );
    assert.equal(saulGuess.ok, true);
    if (saulGuess.ok) assert.equal(saulGuess.entry.feedback.correct, true);
    const saulSchedule = characterScheduleProblems(
      [
        { puzzleId: "emoji-saul", mode: "emoji", day: "2026-05-01", identity: { id: "saul", name: "Saul", aliases: [] } },
        { puzzleId: "quote-saul", mode: "quote", day: null, identity: { id: "saul", name: "Saul", aliases: [] } },
      ],
      { requirePool: true },
    );
    assert.equal(saulSchedule.some((problem) => problem.includes("outside the character pool")), false);
    assert.equal(poolCharacterFor({ id: "saul-king", name: "Saul", aliases: ["King Saul"] })?.id, "saul-king");
    assert.equal(poolCharacterFor({ id: "paul-1", name: "Saul of Tarsus", aliases: [] })?.id, "paul");
    assert.equal(poolCharacterFor({ id: "joseph-1", name: "Joseph", aliases: [] })?.id, "joseph");
    assert.equal(
      poolCharacterFor({ id: "joseph-4", name: "Joseph", aliases: [], label: "of Nazareth" })?.id,
      "joseph-of-nazareth",
    );
    assert.equal(poolCharacterFor({ id: "joseph", name: "Joseph", aliases: [] })?.id, "joseph");
    assert.equal(poolCharacterFor({ id: "joseph-of-nazareth", name: "Joseph", aliases: [] })?.id, "joseph-of-nazareth");
    assert.equal(playerFacingName("joseph-of-nazareth", "Joseph"), "Joseph the Carpenter");
    assert.equal(playerFacingName("elisabeth-1", "Elisabeth"), "Elizabeth");
    assert.equal(playerFacingName("zedek-1", "Zedek Fixture"), "Zedek Fixture");
  });

  it("keeps numbered census ids for shared bare names on the right person", () => {
    const bare = (id: string, name: string) => poolCharacterFor({ id, name, aliases: [] });
    assert.equal(bare("elisabeth", "Elisabeth")?.id, "elizabeth");
    assert.equal(bare("john-the-apostle", "John")?.id, "john-apostle");
    assert.equal(bare("james-1", "James")?.id, "james");
    assert.equal(bare("james-3", "James")?.id, "james-the-just");
    assert.equal(bare("joseph-1", "Joseph")?.id, "joseph");
    assert.equal(bare("joseph-6", "Joseph")?.id, "joseph-of-nazareth");
    assert.equal(bare("joseph-7", "Joseph")?.id, "joseph-of-arimathea");
    assert.equal(bare("mary-1", "Mary")?.id, "mary");
    assert.equal(bare("mary-3", "Mary")?.id, "mary-of-bethany");
    assert.equal(bare("jesus-1", "Jesus")?.id, "jesus");
    assert.equal(bare("james-9", "James"), undefined);
    assert.equal(bare("joseph-9", "Joseph"), undefined);
    assert.equal(bare("mary-9", "Mary"), undefined);
    assert.equal(playerFacingName("james-1", "James"), "James");
    assert.equal(playerFacingName("james-3", "James"), "James the Just");
    assert.equal(playerFacingName("joseph-1", "Joseph"), "Joseph");
    assert.equal(playerFacingName("joseph-6", "Joseph"), "Joseph the Carpenter");
    assert.equal(playerFacingName("joseph-7", "Joseph"), "Joseph of Arimathea");
    assert.equal(playerFacingName("mary-1", "Mary"), "Mary");
    assert.equal(playerFacingName("mary-3", "Mary"), "Mary of Bethany");

    const row = (id: string, name: string): RosterRow => ({
      id,
      name,
      aliases: [],
      label: null,
      testament: "New",
      firstBook: "Matthew",
      roles: ["Disciple"],
      tribe: "Judah",
      era: "Life of Jesus",
      gender: "Male",
    });
    const roster: RosterRow[] = [
      row("james-3", "James"),
      row("joseph-6", "Joseph"),
      row("joseph-7", "Joseph"),
      row("mary-3", "Mary"),
    ];
    const key = personKey(roster);
    assert.equal(key("james-3"), "james-the-just");
    assert.equal(key("james"), "james");
    assert.equal(key("joseph-6"), "joseph-of-nazareth");
    assert.equal(key("joseph-of-nazareth"), "joseph-of-nazareth");
    assert.equal(key("joseph"), "joseph");
    assert.equal(key("joseph-7"), "joseph-of-arimathea");
    assert.equal(key("mary-3"), "mary-of-bethany");
    assert.equal(traitMap(roster, ["joseph-of-nazareth"]).get("joseph-of-nazareth")?.id, "joseph-6");

    const payload: ClassicPayload = {
      kind: "classic",
      characterId: "joseph-6",
      name: "Joseph",
      firstLetter: "J",
      description: "sentinel",
      traits: answer,
    };
    const applied = applyGuess(payload, [], "joseph-of-nazareth", traitMap(roster, ["joseph-of-nazareth"]), key);
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.entry.feedback.correct, true);
    const done = presentGame({ mode: "classic", payload, entries: [applied.entry], puzzleNumber: 3 });
    assert.equal(done.reveal?.answer, "Joseph the Carpenter");
    const other = applyGuess(payload, [], "joseph", traitMap(roster, ["joseph"]), key);
    assert.equal(other.ok, true);
    if (!other.ok) return;
    assert.equal(other.entry.feedback.correct, false);

    const close = characterScheduleProblems(
      [
        { puzzleId: "a", mode: "classic", day: "2026-04-01", identity: { id: "james-1", name: "James", aliases: [] } },
        { puzzleId: "b", mode: "classic", day: "2026-04-02", identity: { id: "james-3", name: "James", aliases: [] } },
        { puzzleId: "c", mode: "classic", day: "2026-04-03", identity: { id: "joseph-1", name: "Joseph", aliases: [] } },
        { puzzleId: "d", mode: "classic", day: "2026-04-04", identity: { id: "joseph-6", name: "Joseph", aliases: [] } },
        { puzzleId: "e", mode: "classic", day: "2026-04-05", identity: { id: "joseph-7", name: "Joseph", aliases: [] } },
        { puzzleId: "f", mode: "classic", day: "2026-04-06", identity: { id: "mary-1", name: "Mary", aliases: [] } },
        { puzzleId: "g", mode: "classic", day: "2026-04-07", identity: { id: "mary-3", name: "Mary", aliases: [] } },
      ],
      {
        requirePool: true,
        eligibleClassic: new Set([
          "james",
          "james-the-just",
          "joseph",
          "joseph-of-nazareth",
          "joseph-of-arimathea",
          "mary",
          "mary-of-bethany",
        ]),
      },
    );
    assert.deepEqual(close, []);
  });

  it("keeps the 7-day gap, separates the same day, and cycles Classic", () => {
    const moses = { id: "moses", name: "Moses", aliases: [] as string[] };
    const gap = characterScheduleProblems(
      [
        { puzzleId: "c1", mode: "classic", day: "2026-01-01", identity: moses },
        { puzzleId: "c2", mode: "classic", day: "2026-01-08", identity: moses },
      ],
      { requirePool: true, eligibleClassic: new Set(["moses"]) },
    );
    assert.deepEqual(gap, []);
    const close = characterScheduleProblems(
      [
        { puzzleId: "c1", mode: "classic", day: "2026-01-01", identity: moses },
        { puzzleId: "c2", mode: "classic", day: "2026-01-07", identity: { id: "moses-1", name: "Moses", aliases: [] } },
      ],
      { requirePool: true, eligibleClassic: new Set(["moses"]) },
    );
    assert.equal(close.some((problem) => problem.startsWith("c2") && problem.includes("within 7 days")), true);
    const shared = characterScheduleProblems(
      [
        { puzzleId: "c1", mode: "classic", day: "2026-01-01", identity: moses },
        { puzzleId: "q1", mode: "quote", day: "2026-01-01", identity: { id: "moses-1", name: "Moses", aliases: [] } },
      ],
      { requirePool: true, eligibleClassic: new Set(["moses"]) },
    );
    assert.equal(shared.some((problem) => problem.includes("shares a character")), true);
    const early = characterScheduleProblems(
      [
        { puzzleId: "c1", mode: "classic", day: "2026-01-01", identity: moses },
        { puzzleId: "c2", mode: "classic", day: "2026-01-09", identity: moses },
      ],
      { requirePool: true, eligibleClassic: new Set(["moses", "aaron"]) },
    );
    assert.equal(early.some((problem) => problem.includes("classic cycle")), true);
    const outside = characterScheduleProblems(
      [{ puzzleId: "c1", mode: "classic", day: "2026-01-01", identity: { id: "zedek-1", name: "Zedek Fixture", aliases: [] } }],
      { requirePool: true },
    );
    assert.equal(outside.some((problem) => problem.includes("outside the character pool")), true);
    assert.equal(outside.some((problem) => problem.includes("Zedek")), false);
  });

  it("treats a pool id and a census id as the same guess", () => {
    const roster: RosterRow[] = [
      {
        id: "elisabeth-1",
        name: "Elisabeth",
        aliases: [],
        label: null,
        testament: "New",
        firstBook: "Luke",
        roles: ["Mother"],
        tribe: "Levi",
        era: "Life of Jesus",
        gender: "Female",
      },
    ];
    const traits = traitMap(roster, ["elizabeth"]);
    assert.equal(traits.get("elizabeth")?.firstBook, "Luke");
    const key = personKey(roster);
    assert.equal(key("elizabeth"), "elizabeth");
    assert.equal(key("elisabeth-1"), "elizabeth");
    const payload: ClassicPayload = {
      kind: "classic",
      characterId: "elisabeth-1",
      name: "Elisabeth",
      firstLetter: "E",
      description: "sentinel",
      traits: answer,
    };
    const applied = applyGuess(payload, [], "elizabeth", traits, key);
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.entry.feedback.correct, true);
    const done = presentGame({ mode: "classic", payload, entries: [applied.entry], puzzleNumber: 1 });
    assert.equal(done.reveal?.answer, "Elizabeth");
    const again = applyGuess(payload, [applied.entry], "elisabeth-1", traits, key);
    assert.equal(again.ok, false);
  });
});

describe("verse order", () => {
  it("points earlier or later in the canon", () => {
    const earlier = verseTile("genesis", "exodus");
    assert.equal(earlier.color, "yellow");
    assert.equal(earlier.arrow, "up");
    const later = verseTile("matthew", "genesis");
    assert.equal(later.color, "gray");
    assert.equal(later.arrow, "down");
  });
});

describe("rate limit", () => {
  it("trips after the window fills", () => {
    const limiter = new RateLimiter(2, 1000);
    assert.equal(limiter.hit("player"), false);
    assert.equal(limiter.hit("player"), false);
    assert.equal(limiter.hit("player"), true);
  });
});
