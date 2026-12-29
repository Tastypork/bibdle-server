import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PNG } from "pngjs";
import { readToken } from "../src/auth/tokens.ts";
import { handleRequest } from "../src/api/router.ts";
import { sql } from "../src/db.ts";
import { CHANNEL_IMAGE_SCALE, CHANNEL_PALETTE, renderChannelCard } from "../src/discord/channel-image.ts";
import { panelsFromRows } from "../src/discord/live.ts";
import { presentGame } from "../src/game/engine.ts";
import { formatRows, scoreboard, windowBoard } from "../src/game/boards.ts";
import { summaryBody } from "../src/game/closeout.ts";
import {
  EMOJI_MISSED_LABEL,
  EMOJI_SOLVED_LABEL,
  PLACEHOLDER_RESULT_COLOR_MODES,
  resultColor,
  resultLabel,
  storedResultColor,
  type ScoredBox,
} from "../src/game/scoring.ts";
import { gameShareText } from "../src/game/share-text.ts";
import type { Entry, QuotePayload } from "../src/game/types.ts";
import { boxEmoji, MODES, maxGuesses } from "../src/modes.ts";
import { ANSWER_ID, loadCorpus } from "./corpus.ts";
import { startDiscordMock } from "./discord-mock.ts";
import { api, signIn, useDatabase } from "./harness.ts";

useDatabase();

const quotePayload: QuotePayload = {
  kind: "quote",
  text: "fixture line",
  book: "Genesis",
  chapter: 1,
  firstLetter: "F",
  speakerId: "fixture-speaker",
  speakerName: "Fixture Speaker",
  ref: "Fixture 1:1",
};

function quoteEntries(count: number, solved: boolean): Entry[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    guess: `g${index}`,
    feedback: { type: "quote", correct: solved && index === count - 1 },
  }));
}

function rounds(correct: boolean[]): Entry[] {
  return correct.map((right, index) => ({
    index,
    guess: right ? "scripture" : "shakespeare",
    feedback: { type: "scripture-or-shakespeare" as const, correct: right, source: "scripture" as const },
  }));
}

function header(text: string): string {
  return text.split("\n")[0] ?? "";
}

describe("result color buckets", () => {
  it("leaves no mode on the placeholder scale", () => {
    assert.deepEqual(PLACEHOLDER_RESULT_COLOR_MODES, []);
    for (const mode of MODES) {
      if (mode === "shakespeare") assert.equal(maxGuesses(mode), 3);
      else assert.equal(maxGuesses(mode), 6);
    }
  });

  it("keeps a stored box only when the row has no guesses to recount", () => {
    assert.equal(storedResultColor("classic", "solved", 2, 1, "yellow"), resultColor(true, 2, "classic"));
    assert.equal(storedResultColor("classic", "solved", 2, 1, "yellow"), "green");
    assert.equal(storedResultColor("verse", "solved", 4, 1, "orange"), "yellow");
    assert.equal(storedResultColor("quote", "missed", 2, 0, "green"), "red");
    assert.equal(storedResultColor("shakespeare", "solved", 3, 1, "red"), "orange");
    assert.equal(storedResultColor("shakespeare", "missed", 1, 2, "red"), "yellow");
    assert.equal(storedResultColor("classic", "solved", 0, 0, "yellow"), "yellow");
    assert.equal(resultColor(true, 9, "classic"), "orange");
    assert.equal(storedResultColor("emoji", "solved", 1, 1, "yellow"), "green");
    assert.equal(storedResultColor("emoji", "solved", 3, 1, "yellow"), "green");
    assert.equal(storedResultColor("emoji", "solved", 6, 1, "orange"), "green");
    assert.equal(storedResultColor("emoji", "missed", 6, 0, "green"), "red");
    assert.equal(storedResultColor("emoji", "solved", 0, 0, "yellow"), "green");
    assert.equal(storedResultColor("emoji", "missed", 0, 0, "orange"), "red");
    assert.equal(resultColor(true, 1, "emoji"), "green");
    assert.equal(resultColor(true, 3, "emoji"), "green");
    assert.equal(resultColor(true, 6, "emoji"), "green");
    assert.equal(resultColor(false, 6, "emoji"), "red");
  });
});

describe("result color consumers", () => {
  it("builds the game view, including practice, from resultColor", () => {
    const buckets: Array<[number, ScoredBox]> = [
      [1, "green"],
      [2, "green"],
      [3, "yellow"],
      [4, "yellow"],
      [5, "orange"],
      [6, "orange"],
    ];
    for (const [count, box] of buckets) {
      const view = presentGame({
        mode: "quote",
        payload: quotePayload,
        entries: quoteEntries(count, true),
        puzzleNumber: 7,
      });
      assert.equal(view.box, box);
      assert.equal(view.box, resultColor(true, count, "quote"));
      assert.equal(view.result, `${count}/6`);
    }
    const missed = presentGame({
      mode: "quote",
      payload: quotePayload,
      entries: quoteEntries(6, false),
      puzzleNumber: 7,
    });
    assert.equal(missed.box, "red");
    assert.equal(missed.box, resultColor(false, 6, "quote"));
    assert.equal(missed.result, "X/6");

    const passage = presentGame({
      mode: "shakespeare",
      payload: {
        kind: "shakespeare",
        rounds: [
          { source: "scripture", attribution: "Fixture 1:1", text: "fixture round one" },
          { source: "scripture", attribution: "Fixture 1:2", text: "fixture round two" },
          { source: "shakespeare", attribution: "Fixture Play", text: "fixture round three" },
        ],
      },
      entries: rounds([true, false, false]),
      puzzleNumber: 7,
    });
    assert.equal(passage.box, "orange");
    assert.equal(passage.box, resultColor(true, 1, "shakespeare"));
    assert.equal(passage.result, "1/3");

    const emojiPayload = {
      kind: "emoji" as const,
      characterId: "fixture-emoji",
      name: "Fixture Emoji",
      emoji: [
        { emoji: "a", meaning: "one" },
        { emoji: "b", meaning: "two" },
        { emoji: "c", meaning: "three" },
      ],
      hint: "fixture",
    };
    for (const count of [1, 3, 6]) {
      const entries: Entry[] = Array.from({ length: count }, (_, index) => ({
        index,
        guess: `g${index}`,
        feedback: { type: "emoji", correct: index === count - 1 },
      }));
      const view = presentGame({ mode: "emoji", payload: emojiPayload, entries, puzzleNumber: 7 });
      assert.equal(view.box, "green");
      assert.equal(view.box, resultColor(true, count, "emoji"));
      assert.equal(view.result, "✓");
      assert.equal(view.result, EMOJI_SOLVED_LABEL);
      assert.equal(resultLabel("emoji", { status: "solved", box: "green", points: 3 }, entries), "✓");
    }
    const emojiMissedEntries: Entry[] = Array.from({ length: 6 }, (_, index) => ({
      index,
      guess: `g${index}`,
      feedback: { type: "emoji", correct: false },
    }));
    const emojiMissed = presentGame({
      mode: "emoji",
      payload: emojiPayload,
      entries: emojiMissedEntries,
      puzzleNumber: 7,
    });
    assert.equal(emojiMissed.box, "red");
    assert.equal(emojiMissed.result, "✗");
    assert.equal(emojiMissed.result, EMOJI_MISSED_LABEL);
    const inProgress = presentGame({
      mode: "emoji",
      payload: emojiPayload,
      entries: [
        { index: 0, guess: "g0", feedback: { type: "emoji", correct: false } },
        { index: 1, guess: "g1", feedback: { type: "emoji", correct: false } },
      ],
      puzzleNumber: 7,
    });
    assert.equal(inProgress.status, "in_progress");
    assert.equal(inProgress.guesses_used, 2);
    assert.equal(inProgress.max_guesses, 6);
    assert.equal(inProgress.result, undefined);
    assert.equal(inProgress.box, undefined);
  });

  it("paints the share-text result square from resultColor, not a stale box", () => {
    const cases: Array<{ count: number; solved: boolean; stale: string; result: string; box: ScoredBox }> = [
      { count: 1, solved: true, stale: "yellow", result: "1/6", box: "green" },
      { count: 2, solved: true, stale: "yellow", result: "2/6", box: "green" },
      { count: 3, solved: true, stale: "green", result: "3/6", box: "yellow" },
      { count: 4, solved: true, stale: "orange", result: "4/6", box: "yellow" },
      { count: 5, solved: true, stale: "yellow", result: "5/6", box: "orange" },
      { count: 6, solved: true, stale: "green", result: "6/6", box: "orange" },
      { count: 6, solved: false, stale: "green", result: "X/6", box: "red" },
    ];
    for (const item of cases) {
      const text = gameShareText({
        mode: "quote",
        puzzleNumber: 7,
        box: item.stale,
        result: item.result,
        entries: quoteEntries(item.count, item.solved),
      });
      const line = header(text);
      assert.equal(line.includes(boxEmoji(item.box)), true, line);
      assert.equal(line.includes(boxEmoji(resultColor(item.solved, item.count, "quote"))), true, line);
      assert.equal(item.box, resultColor(item.solved, item.count, "quote"));
    }
    const passageColors: Array<[boolean[], ScoredBox]> = [
      [[true, true, true], "green"],
      [[true, true, false], "yellow"],
      [[true, false, false], "orange"],
      [[false, false, false], "red"],
    ];
    for (const [correct, box] of passageColors) {
      const right = correct.filter(Boolean).length;
      const text = gameShareText({
        mode: "shakespeare",
        puzzleNumber: 7,
        box: box === "red" ? "green" : "red",
        result: `${right}/3`,
        entries: rounds(correct),
      });
      assert.equal(header(text).includes(boxEmoji(box)), true);
      assert.equal(box, resultColor(right === 3, right, "shakespeare"));
    }
    const open = gameShareText({
      mode: "quote",
      puzzleNumber: 7,
      box: "yellow",
      result: "1/6",
      entries: quoteEntries(1, false),
    });
    assert.match(header(open), /🟨 1\/6/);
    for (const count of [1, 3, 6]) {
      const entries: Entry[] = Array.from({ length: count }, (_, index) => ({
        index,
        guess: `g${index}`,
        feedback: { type: "emoji", correct: index === count - 1 },
      }));
      const text = gameShareText({
        mode: "emoji",
        puzzleNumber: 7,
        box: "yellow",
        result: "✓",
        entries,
      });
      assert.equal(header(text).includes("🟩"), true, header(text));
      assert.equal(header(text).includes("✓"), true, header(text));
      assert.equal(header(text).includes(`${count}/6`), false, header(text));
    }
    const missedEmoji = gameShareText({
      mode: "emoji",
      puzzleNumber: 7,
      box: "green",
      result: "✗",
      entries: Array.from({ length: 6 }, (_, index) => ({
        index,
        guess: `g${index}`,
        feedback: { type: "emoji" as const, correct: false },
      })),
    });
    assert.equal(header(missedEmoji).includes("🟥"), true, header(missedEmoji));
    assert.equal(header(missedEmoji).includes("✗"), true, header(missedEmoji));
    assert.equal(header(missedEmoji).includes("X/6"), false, header(missedEmoji));
  });

  it("repaints the API, scoreboard, summary, image, and share text from resultColor", async () => {
    const { today } = await loadCorpus();
    const { token, player } = await signIn();
    const wrong = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 0, guess_id: "nilo-1" },
    });
    assert.equal(wrong.status, 200, wrong.text);
    const solved = await api("POST", "/api/game/classic/guess", {
      token,
      guild: "111",
      body: { index: 1, guess_id: ANSWER_ID },
    });
    assert.equal(solved.status, 200, solved.text);
    assert.equal(solved.json?.box, "green");
    assert.equal(solved.json?.box, resultColor(true, 2, "classic"));
    assert.equal(solved.json?.result, "2/6");

    const card = await sql().one<{ payload: { rounds?: Array<{ source?: string }> } }>(
      `SELECT payload FROM puzzles WHERE mode = 'shakespeare' AND day = $1`,
      [today],
    );
    const sources = (card?.payload.rounds ?? []).map((round) => round.source ?? "");
    assert.equal(sources.length, 3);
    const opposite = (source: string) => (source === "scripture" ? "shakespeare" : "scripture");
    const answers = [sources[0] ?? "scripture", opposite(sources[1] ?? ""), opposite(sources[2] ?? "")];
    let passageBox: unknown;
    for (const [index, answer] of answers.entries()) {
      const response = await api("POST", "/api/game/scripture-or-shakespeare/guess", {
        token,
        guild: "111",
        body: { index, answer },
      });
      assert.equal(response.status, 200, response.text);
      passageBox = response.json?.box;
    }
    assert.equal(passageBox, "orange");
    assert.equal(passageBox, resultColor(true, 1, "shakespeare"));

    await sql().all(`UPDATE games SET box = 'yellow' WHERE mode = 'classic'`);
    await sql().all(`UPDATE games SET box = 'red' WHERE mode = 'shakespeare'`);
    const stored = await sql().all<{ mode: string; box: string }>(`SELECT mode, box FROM games ORDER BY mode`);
    assert.equal(stored.find((row) => row.mode === "classic")?.box, "yellow");
    assert.equal(stored.find((row) => row.mode === "shakespeare")?.box, "red");

    const day = await api("GET", "/api/day", { token, guild: "111" });
    const games = day.json?.games as {
      classic: { box?: string };
      "scripture-or-shakespeare": { box?: string };
    };
    assert.equal(games.classic.box, "green");
    assert.equal(games.classic.box, resultColor(true, 2, "classic"));
    assert.equal(games["scripture-or-shakespeare"].box, "orange");
    assert.equal(games["scripture-or-shakespeare"].box, resultColor(true, 1, "shakespeare"));

    const again = await api("GET", "/api/game/classic", { token, guild: "111" });
    assert.equal(again.json?.box, resultColor(true, 2, "classic"));
    const perfect = (again.json?.streak as { perfect?: { current?: number } } | undefined)?.perfect?.current;
    assert.equal(perfect, 1);

    const boardResponse = await api("GET", "/api/scoreboard?day=today", { token, guild: "111" });
    const apiRows = boardResponse.json?.rows as Array<{ boxes: string[] }>;
    assert.equal(apiRows[0]?.boxes[0], resultColor(true, 2, "classic"));
    assert.equal(apiRows[0]?.boxes[4], resultColor(true, 1, "shakespeare"));
    const leaders = await api("GET", "/api/leaderboard?period=today", { token, guild: "111" });
    const leaderRows = leaders.json?.rows as Array<{ boxes: string[] }>;
    assert.deepEqual(leaderRows[0]?.boxes, apiRows[0]?.boxes);

    const board = await scoreboard("111", "today");
    const line = formatRows(board.rows);
    assert.match(line, /🟩⬛⬛⬛🟧/);
    const summary = await summaryBody("111", board.date_pt, board.rows, board.puzzle_number);
    const summaryLine = summary.split("\n").find((item) => item.includes("Ada Player")) ?? "";
    assert.match(summaryLine, /🟩⬛⬛⬛🟧/);

    const live = await windowBoard("111", [player.id]);
    assert.deepEqual(live.rows[0]?.boxes, apiRows[0]?.boxes);
    const rendered = await renderChannelCard({
      puzzleNumber: live.puzzle_number,
      players: panelsFromRows(live.rows),
    });
    const png = PNG.sync.read(Buffer.from(rendered.png));
    const panel = rendered.layout.panels[0];
    assert.ok(panel);
    assert.ok(near(pixel(png, panel.boxes[0]?.fillX ?? 0, panel.boxes[0]?.fillY ?? 0), CHANNEL_PALETTE.green));
    assert.ok(near(pixel(png, panel.boxes[4]?.fillX ?? 0, panel.boxes[4]?.fillY ?? 0), CHANNEL_PALETTE.orange));

    const mock = await startDiscordMock();
    process.env.DISCORD_API_BASE = mock.url;
    process.env.DISCORD_BOT_TOKEN = "test-bot-token";
    try {
      const classicShare = await share(token, "classic");
      assert.equal(classicShare.status, 200, classicShare.text);
      assert.match(mock.messages.at(-1) ?? "", /Classic 🟩 2\/6/);
      const dayShare = await share(token, "day");
      assert.equal(dayShare.status, 200, dayShare.text);
      assert.match(mock.messages.at(-1) ?? "", /🟩⬛⬛⬛🟧/);
    } finally {
      delete process.env.DISCORD_API_BASE;
      delete process.env.DISCORD_BOT_TOKEN;
      await mock.close();
    }

    const seen = await sql().all<{ id: string }>(`SELECT id FROM puzzles WHERE mode = 'classic' AND id <> 'seed-classic'`);
    const next = await api("POST", "/api/practice/classic/next", { body: { seen_ids: seen.map((row) => row.id) } });
    assert.equal(next.status, 200, next.text);
    const claims = readToken(String(next.json?.practice_id), "practice");
    assert.equal(claims?.puzzleId, "seed-classic");
    const seed = await sql().one<{ payload: { characterId?: string } }>(`SELECT payload FROM puzzles WHERE id = 'seed-classic'`);
    const practice = await api("POST", "/api/practice/classic/guess", {
      body: { practice_id: next.json?.practice_id, entries: [{ guess_id: "nilo-1" }], guess: seed?.payload.characterId },
    });
    assert.equal(practice.status, 200, practice.text);
    assert.equal(practice.json?.box, "green");
    assert.equal(practice.json?.box, resultColor(true, 2, "classic"));
  });
});

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function share(token: string, game: string): Promise<{ status: number; text: string }> {
  const form = new FormData();
  form.set("guild_id", "111");
  form.set("channel_id", "222");
  form.set("game", game);
  form.set("image", new Blob([PNG_BYTES], { type: "image/png" }), "card.png");
  const response = await handleRequest(
    new Request("http://bibdle.test/api/share", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    }),
  );
  return { status: response.status, text: await response.text() };
}

function pixel(png: PNG, x: number, y: number): number[] {
  const sx = Math.min(png.width - 1, Math.max(0, Math.round(x * CHANNEL_IMAGE_SCALE)));
  const sy = Math.min(png.height - 1, Math.max(0, Math.round(y * CHANNEL_IMAGE_SCALE)));
  const index = (png.width * sy + sx) * 4;
  return [png.data[index] ?? 0, png.data[index + 1] ?? 0, png.data[index + 2] ?? 0, png.data[index + 3] ?? 0];
}

function near(actual: number[], expected: string): boolean {
  const rgb = [
    Number.parseInt(expected.slice(1, 3), 16),
    Number.parseInt(expected.slice(3, 5), 16),
    Number.parseInt(expected.slice(5, 7), 16),
  ];
  return Math.abs(actual[0] - rgb[0]) <= 16 && Math.abs(actual[1] - rgb[1]) <= 16 && Math.abs(actual[2] - rgb[2]) <= 16;
}
