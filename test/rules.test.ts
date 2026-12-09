import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCharacterGuessList } from "../src/content/guess-list.ts";
import { ContentError } from "../src/errors.ts";
import { classicTiles, verseTile } from "../src/game/feedback.ts";
import { applyGuess, hintsFor, presentGame } from "../src/game/engine.ts";
import { scoreGame } from "../src/game/scoring.ts";
import { gameShareText } from "../src/game/share-text.ts";
import { dailyStreak } from "../src/game/streaks.ts";
import type { ClassicPayload, Entry, TraitCharacter } from "../src/game/types.ts";
import { laDateString, laHour, laMidnightUtc, nextLaMidnightUtc } from "../src/time.ts";
import { RateLimiter } from "../src/rate-limit.ts";
import { hiddenKeys } from "./harness.ts";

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

  it("scores a settled out-of-pool guess against a later Benjamin warrior", () => {
    const abner = {
      testament: "Old",
      firstBook: "1 Samuel",
      roles: ["Warrior"],
      tribe: "Benjamin",
      era: "United kingdom",
      gender: "Male",
    };
    const dinah = trait({
      id: "dinah",
      firstBook: "Genesis",
      roles: ["Other"],
      tribe: "Hebrew",
      era: "Patriarchs",
      gender: "Female",
    });
    const tiles = classicTiles(abner, dinah, false);
    const by = Object.fromEntries(tiles.map((tile) => [tile.trait, tile]));
    assert.equal(by.testament?.color, "green");
    assert.equal(by.testament?.value, "Old");
    assert.equal(by.book?.color, "gray");
    assert.equal(by.book?.value, "Genesis");
    assert.equal(by.role?.color, "gray");
    assert.equal(by.role?.value, "Other");
    assert.equal(by.role?.not_stated, undefined);
    assert.equal(by.people?.color, "gray");
    assert.equal(by.people?.value, "Hebrew");
    assert.equal(by.people?.not_stated, undefined);
    assert.equal(by.era?.color, "gray");
    assert.equal(by.era?.arrow, "down");
    assert.equal(by.era?.value, "Patriarchs");
    assert.equal(by.era?.not_stated, undefined);
    assert.equal(by.gender?.color, "gray");
    assert.equal(by.gender?.value, "Female");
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
  it("scores guess games from 6 down to 1 and misses at 0", () => {
    const solved = (count: number) => {
      const entries: Entry[] = Array.from({ length: count }, (_, index) => ({
        index,
        guess: String(index),
        feedback: { type: "quote", correct: index === count - 1 },
      }));
      return scoreGame("classic", entries, false);
    };
    assert.deepEqual(solved(1), { status: "solved", box: "green", points: 6 });
    assert.deepEqual(solved(3), { status: "solved", box: "yellow", points: 4 });
    assert.deepEqual(solved(6), { status: "solved", box: "orange", points: 1 });
    const missed: Entry[] = Array.from({ length: 6 }, (_, index) => ({
      index,
      guess: String(index),
      feedback: { type: "quote", correct: false },
    }));
    assert.deepEqual(scoreGame("quote", missed, false), { status: "missed", box: "red", points: 0 });
    assert.deepEqual(scoreGame("quote", missed.slice(0, 2), true), { status: "missed", box: "red", points: 0 });
  });

  it("scores scripture or shakespeare at 2 points a round and never orange", () => {
    const rounds = (correct: boolean[]) =>
      correct.map((right, index) => ({
        index,
        guess: right ? "scripture" : "shakespeare",
        feedback: { type: "scripture-or-shakespeare" as const, correct: right, source: "scripture" as const },
      }));
    assert.deepEqual(scoreGame("shakespeare", rounds([true, true, true]), false), { status: "solved", box: "green", points: 6 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true, true, false]), false), { status: "solved", box: "yellow", points: 4 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true, false, false]), false), { status: "solved", box: "red", points: 2 });
    assert.deepEqual(scoreGame("shakespeare", rounds([false, false, false]), false), { status: "solved", box: "red", points: 0 });
    assert.deepEqual(scoreGame("shakespeare", rounds([true]), true), { status: "missed", box: "red", points: 2 });
  });
});

function emptyTraits() {
  const tile = { value: "x", color: "gray" as const };
  return { testament: tile, book: tile, role: tile, people: tile, era: tile, gender: tile };
}

describe("hints and reveal", () => {
  const payload: ClassicPayload = {
    kind: "classic",
    characterId: "zedek-1",
    name: "Zedek Fixture",
    firstLetter: "Z",
    description: "FAKE-DESCRIPTION-SENTINEL",
    traits: answer,
  };

  it("holds the first letter until the fourth wrong guess and the answer until the end", () => {
    const wrong: Entry[] = [0, 1, 2].map((index) => ({
      index,
      guess: `g${index}`,
      feedback: { type: "classic" as const, correct: false, traits: emptyTraits() },
    }));
    assert.deepEqual(hintsFor(payload, wrong), []);
    const fourth = [...wrong, { index: 3, guess: "g3", feedback: { type: "classic" as const, correct: false, traits: emptyTraits() } }];
    assert.deepEqual(hintsFor(payload, fourth), [{ id: "first_letter", value: "Z" }]);
    const early = presentGame({ mode: "classic", payload, entries: fourth, puzzleNumber: 7 });
    assert.equal(JSON.stringify(early).includes("Zedek Fixture"), false);
    assert.equal(JSON.stringify(early).includes("FAKE-DESCRIPTION-SENTINEL"), false);
    assert.deepEqual(hiddenKeys(early), []);
    const characters = new Map<string, TraitCharacter>([["zedek-1", trait({ id: "zedek-1" })]]);
    const applied = applyGuess(payload, fourth, "zedek-1", characters);
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    const done = presentGame({ mode: "classic", payload, entries: [...fourth, applied.entry], puzzleNumber: 7 });
    assert.equal(done.reveal?.answer, "Zedek Fixture");
    assert.equal(JSON.stringify(done.reveal).includes("portrait_url"), false);
    assert.equal(done.box, "orange");
    assert.deepEqual(hiddenKeys(done), []);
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
    assert.match(text, /^Bibdle #42 Classic 🟨 3\/6\n⬛🟨🟨⬛⬛⬇️🟩\nhttps:\/\/bibdle\.jdoc\.cc$/);
    assert.equal(text.includes("Zedek"), false);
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

  it("keeps only public fields", () => {
    const list = buildCharacterGuessList([
      { id: "a", name: "Ada", aliases: ["Adah"], sameNameLabel: "Ada, the elder", testament: "Old" },
      { id: "b", name: "Ada", aliases: ["Adah"], sameNameLabel: "Ada, the younger", testament: "New" },
    ]);
    const labeled = list.find((entry) => entry.id === "a");
    assert.equal(labeled?.same_name_label, "Ada, the elder");
    assert.equal(labeled !== undefined && "label" in labeled, false);
    const unlabeled = list.find((entry) => entry.id === "god");
    assert.equal(unlabeled !== undefined && "same_name_label" in unlabeled, false);
    assert.equal(unlabeled !== undefined && "label" in unlabeled, false);
    for (const entry of list) {
      assert.equal("label" in entry, false);
      assert.deepEqual(
        Object.keys(entry).filter((key) => !["id", "name", "same_name_label", "aliases", "testament"].includes(key)),
        [],
      );
    }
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
