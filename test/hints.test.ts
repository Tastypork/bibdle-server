import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quoteSpeakerSharesBook } from "../src/content/quote-pool.ts";
import { applyTriviaBundle } from "../src/content/trivia.ts";
import { hintsFor, presentGame, promptFor } from "../src/game/engine.ts";
import { letterMask } from "../src/game/letters.ts";
import type { ClassicPayload, Entry, QuotePayload, TraitName } from "../src/game/types.ts";
import { hiddenKeys } from "./harness.ts";

const traits = {
  testament: "Old",
  firstBook: "Genesis",
  roles: ["Prophet"],
  tribe: "Judah",
  era: "Patriarchs",
  gender: "Male",
};

function tiles(): Record<TraitName, { value: string; color: "gray" }> {
  const tile = { value: "x", color: "gray" as const };
  return { testament: tile, book: tile, role: tile, people: tile, era: tile, gender: tile };
}

function classicEntries(results: boolean[]): Entry[] {
  return results.map((correct, index) => ({
    index,
    guess: `g${index}`,
    feedback: { type: "classic", correct, traits: tiles() },
  }));
}

function quoteEntries(results: boolean[]): Entry[] {
  return results.map((correct, index) => ({
    index,
    guess: `g${index}`,
    feedback: { type: "quote", correct },
  }));
}

function classic(partial: Partial<ClassicPayload> = {}): ClassicPayload {
  return {
    kind: "classic",
    characterId: "zedek-1",
    name: "Zedek Fixture",
    firstLetter: "Z",
    description: "FAKE-DESCRIPTION-SENTINEL",
    traits,
    ...partial,
  };
}

const quote: QuotePayload = {
  kind: "quote",
  text: "SYNTH quote line with no names",
  book: "Genesis",
  chapter: 12,
  firstLetter: "Z",
  speakerId: "zedek-1",
  speakerName: "Zedek Fixture",
  ref: "Genesis 12:1",
};

describe("classic letter mask", () => {
  it("reveals from the left and never the last letter", () => {
    assert.equal(letterMask("Zedek Fixture", 1), "Z____ _______");
    assert.equal(letterMask("Zedek Fixture", 2), "Ze___ _______");
    assert.equal(letterMask("Zedek Fixture", 3), "Zed__ _______");
    assert.equal(letterMask("Zedek Fixture", 4), "Zede_ _______");
    assert.equal(letterMask("Peg", 1), "P__");
    assert.equal(letterMask("Peg", 2), "Pe_");
    assert.equal(letterMask("Peg", 3), "Pe_");
    assert.equal(letterMask("Jo", 1), "J_");
    assert.equal(letterMask("Jo", 3), "J_");
    assert.equal(letterMask("Q", 1), "_");
    assert.equal(letterMask("Q", 3), "_");
  });

  it("keeps spaces and punctuation in place", () => {
    assert.equal(letterMask("Ann Lee", 1), "A__ ___");
    assert.equal(letterMask("Ann Lee", 2), "An_ ___");
    assert.equal(letterMask("Ann Lee", 3), "Ann ___");
    assert.equal(letterMask("Jo-An Pike", 1), "J_-__ ____");
    assert.equal(letterMask("Jo-An Pike", 2), "Jo-__ ____");
    assert.equal(letterMask("Jo-An Pike", 3), "Jo-A_ ____");
    assert.equal(letterMask("O'Mae Quin", 1), "O'___ ____");
    assert.equal(letterMask("O'Mae Quin", 2), "O'M__ ____");
    assert.equal(letterMask("O'Mae Quin", 3), "O'Ma_ ____");
    assert.equal(letterMask("Pike.", 3), "Pik_.");
    assert.equal(letterMask("Joseph the Carpenter", 1), "J_____ ___ _________");
    assert.equal(letterMask("Joseph the Carpenter", 3), "Jos___ ___ _________");
  });
});

describe("classic letter hints", () => {
  const payload = classic();

  it("unlocks one letter before guess 2, 4, and 5 only after that earlier guess was wrong", () => {
    const mask = (results: boolean[]) => hintsFor(payload, classicEntries(results));
    assert.deepEqual(mask([]), []);
    assert.deepEqual(mask([false]), [{ id: "letters", value: "Z____ _______" }]);
    assert.deepEqual(mask([false, false]), [{ id: "letters", value: "Z____ _______" }]);
    assert.deepEqual(mask([false, false, false]), [{ id: "letters", value: "Ze___ _______" }]);
    assert.deepEqual(mask([false, false, false, false]), [{ id: "letters", value: "Zed__ _______" }]);
    assert.deepEqual(mask([false, false, false, false, false]), [{ id: "letters", value: "Zed__ _______" }]);
    assert.deepEqual(mask([false, false, false, false, false, false]), [{ id: "letters", value: "Zed__ _______" }]);
  });

  it("stops later letters when a guess solves the game", () => {
    const mask = (results: boolean[]) => hintsFor(payload, classicEntries(results));
    assert.deepEqual(mask([true]), []);
    assert.deepEqual(mask([false, true]), [{ id: "letters", value: "Z____ _______" }]);
    assert.deepEqual(mask([false, false, true]), [{ id: "letters", value: "Z____ _______" }]);
    assert.deepEqual(mask([false, false, false, true]), [{ id: "letters", value: "Ze___ _______" }]);
    assert.deepEqual(mask([false, false, false, false, true]), [{ id: "letters", value: "Zed__ _______" }]);
  });

  it("hides the answer name and unrevealed letters before the game ends", () => {
    for (const results of [[], [false], [false, false], [false, false, false], [false, false, false, false], [false, false, false, false, false]]) {
      const view = presentGame({ mode: "classic", payload, entries: classicEntries(results), puzzleNumber: 7 });
      const text = JSON.stringify(view);
      assert.equal(view.status === "finished", results.length >= 6);
      if (results.length < 6) {
        assert.equal(text.includes("Zedek Fixture"), false);
        assert.equal(text.includes("Fixture"), false);
        assert.equal(text.includes("FAKE-DESCRIPTION-SENTINEL"), false);
        assert.equal(text.includes("zedek-1"), false);
        assert.equal(text.includes("displayName"), false);
        assert.equal(view.reveal, undefined);
      }
      assert.deepEqual(hiddenKeys(view), []);
    }
    const solved = presentGame({ mode: "classic", payload, entries: classicEntries([false, true]), puzzleNumber: 7 });
    assert.equal(solved.reveal?.answer, "Zedek Fixture");
    assert.equal(solved.hints_unlocked[0]?.value, "Z____ _______");
    assert.equal(JSON.stringify(solved.reveal).includes("portrait_url"), false);
  });

  it("uses the display name and adds nothing once eligible letters run out", () => {
    const joseph = classic({ characterId: "joseph-6", name: "Joseph", firstLetter: "J" });
    const open = presentGame({ mode: "classic", payload: joseph, entries: classicEntries([false, false, false, false]), puzzleNumber: 1 });
    assert.equal(open.hints_unlocked[0]?.value, "Jos___ ___ _________");
    assert.equal(JSON.stringify(open).includes("Joseph"), false);
    assert.equal(JSON.stringify(open).includes("Carpenter"), false);
    const short = classic({ characterId: "peg-1", name: "Peg", firstLetter: "P" });
    assert.equal(hintsFor(short, classicEntries([false, false, false, false]))[0]?.value, "Pe_");
    const punct = classic({ characterId: "omae-1", name: "O'Mae Quin", firstLetter: "O" });
    const view = presentGame({ mode: "classic", payload: punct, entries: classicEntries([false]), puzzleNumber: 1 });
    assert.equal(view.hints_unlocked[0]?.value, "O'___ ____");
    assert.equal(JSON.stringify(view).includes("O'Mae Quin"), false);
    assert.equal(JSON.stringify(view).includes("Quin"), false);
  });
});

describe("quote hints", () => {
  it("unlocks first letter, then book, then chapter on the same wrong-guess thresholds", () => {
    const hints = (results: boolean[]) => hintsFor(quote, quoteEntries(results));
    assert.deepEqual(hints([]), []);
    assert.deepEqual(hints([false]), [{ id: "first_letter", value: "Z" }]);
    assert.deepEqual(hints([false, false]), [{ id: "first_letter", value: "Z" }]);
    assert.deepEqual(hints([false, false, false]), [
      { id: "first_letter", value: "Z" },
      { id: "book", value: "Genesis" },
    ]);
    assert.deepEqual(hints([false, false, false, false]), [
      { id: "first_letter", value: "Z" },
      { id: "book", value: "Genesis" },
      { id: "chapter", value: "12" },
    ]);
    assert.deepEqual(hints([false, false, false, false, false, false]), [
      { id: "first_letter", value: "Z" },
      { id: "book", value: "Genesis" },
      { id: "chapter", value: "12" },
    ]);
    assert.deepEqual(hints([true]), []);
    assert.deepEqual(hints([false, true]), [{ id: "first_letter", value: "Z" }]);
    assert.deepEqual(hints([false, false, true]), [{ id: "first_letter", value: "Z" }]);
    assert.deepEqual(hints([false, false, false, true]), [
      { id: "first_letter", value: "Z" },
      { id: "book", value: "Genesis" },
    ]);
  });

  it("hides the speaker until the game ends", () => {
    const view = presentGame({ mode: "quote", payload: quote, entries: quoteEntries([false, false]), puzzleNumber: 4 });
    const text = JSON.stringify(view);
    assert.equal(text.includes("Zedek Fixture"), false);
    assert.equal(text.includes("Genesis"), false);
    assert.equal(text.includes("Genesis 12:1"), false);
    assert.equal(view.reveal, undefined);
    const book = presentGame({ mode: "quote", payload: quote, entries: quoteEntries([false, false, false]), puzzleNumber: 4 });
    assert.equal(JSON.stringify(book).includes("Zedek Fixture"), false);
    assert.equal(JSON.stringify(book).includes("Genesis 12:1"), false);
    assert.equal(book.hints_unlocked.some((hint) => hint.id === "book"), true);
    assert.equal(book.hints_unlocked.some((hint) => hint.id === "chapter"), false);
  });

  it("keeps the book-name pool rule", () => {
    assert.equal(quoteSpeakerSharesBook("Ruth", "Ruth"), true);
    assert.equal(quoteSpeakerSharesBook("Samuel", "1 Samuel"), true);
    assert.equal(quoteSpeakerSharesBook("John the Baptist", "John"), true);
    assert.equal(quoteSpeakerSharesBook("Solomon", "Song of Solomon"), true);
    assert.equal(quoteSpeakerSharesBook("Simon Peter", "1 Peter"), true);
    assert.equal(quoteSpeakerSharesBook("Nilo Fixture", "Genesis"), false);
    assert.equal(quoteSpeakerSharesBook("King", "1 Kings"), false);
    assert.equal(quoteSpeakerSharesBook("John the Baptist", "Song of Solomon"), false);
  });
});

describe("classic trivia choice", () => {
  it("uses the recorded 0-based line and does not copy refs or other lines", () => {
    const puzzles = [
      { id: "puzzle-a", character_id: "census-a", name: "Ada Fixture" },
      { id: "puzzle-b", character_id: "census-b", name: "Bo Fixture" },
      { id: "puzzle-c", character_id: "census-c", name: "Cy Fixture", trivia: "STALE-LINE" },
    ];
    const applied = applyTriviaBundle(puzzles, {
      line_index_base: 0,
      characters: [
        {
          character_id: "trivia-a",
          display_name: "Ada Fixture",
          trivia: [
            { text: "SYNTH-LINE-A", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
            { text: "SYNTH-LINE-B", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
          ],
        },
        {
          character_id: "trivia-b",
          display_name: "Bo Fixture",
          trivia: [
            { text: "SYNTH-LINE-C", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
            { text: "SYNTH-LINE-D", refs: ["REF-SENTINEL-DO-NOT-STORE"] },
          ],
        },
      ],
      classic_puzzle_lines: [
        { puzzle_id: "puzzle-a", batch: "m1", character_id: "census-a", trivia_character_id: "trivia-a", line_index: 0 },
        { puzzle_id: "puzzle-b", batch: "m2", character_id: "census-b", trivia_character_id: "trivia-b", line_index: 1 },
      ],
    });
    assert.deepEqual(applied.problems, []);
    assert.equal(puzzles[0]?.trivia, "SYNTH-LINE-A");
    assert.equal(puzzles[1]?.trivia, "SYNTH-LINE-D");
    assert.equal("trivia" in puzzles[2], false);
    const stored = JSON.stringify(puzzles);
    assert.equal(stored.includes("REF-SENTINEL-DO-NOT-STORE"), false);
    assert.equal(stored.includes("SYNTH-LINE-B"), false);
    assert.equal(stored.includes("SYNTH-LINE-C"), false);
    assert.equal(stored.includes("STALE-LINE"), false);
    const prompt = promptFor(classic({ trivia: puzzles[0]?.trivia, name: "Ada Fixture", characterId: "census-a" }), [], false);
    assert.deepEqual(prompt, { type: "classic", text: "Name the character", trivia: "SYNTH-LINE-A" });
    const plain = promptFor(classic({ name: "Cy Fixture", characterId: "census-c" }), [], false);
    assert.deepEqual(plain, { type: "classic", text: "Name the character" });
    assert.equal("trivia" in plain, false);
  });
});
