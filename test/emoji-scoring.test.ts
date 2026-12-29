import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PNG } from "pngjs";
import { handleRequest } from "../src/api/router.ts";
import { sql } from "../src/db.ts";
import { CHANNEL_IMAGE_SCALE, CHANNEL_PALETTE, renderChannelCard } from "../src/discord/channel-image.ts";
import { panelsFromRows } from "../src/discord/live.ts";
import { formatRows, leaderboard, scoreboard, windowBoard } from "../src/game/boards.ts";
import { summaryBody } from "../src/game/closeout.ts";
import {
  EMOJI_MISSED_LABEL,
  EMOJI_MISSED_TEXT,
  EMOJI_SOLVED_LABEL,
  EMOJI_SOLVED_POINTS,
  EMOJI_SOLVED_TEXT,
} from "../src/game/scoring.ts";
import { addDays, pacificMonth, pacificWeek } from "../src/time.ts";
import { loadCorpus } from "./corpus.ts";
import { startDiscordMock } from "./discord-mock.ts";
import { api, assertNoHidden, signIn, useDatabase } from "./harness.ts";

useDatabase();

const WRONG_IDS = ["nilo-1", "pim-1", "heb-1", "quo-1", "seedra-1", "poolia-1", "sol-1", "tam-1", "zedek-1"];

describe("emoji pass/fail scoring", () => {
  it("scores solves on guesses 1, 3, and 6 as green ✓ and 3 points, and a miss as red ✗ and 0", async () => {
    const { today } = await loadCorpus();
    const answer = await emojiAnswer(today);
    const wrong = WRONG_IDS.filter((id) => id !== answer);

    const first = await signIn("emoji-1", "Guess One");
    const solvedFirst = await playEmoji(first.token, [answer]);
    assert.equal(solvedFirst.json?.box, "green");
    assert.equal(solvedFirst.json?.result, EMOJI_SOLVED_LABEL);
    assert.equal(solvedFirst.json?.result, "✓");
    assert.equal(solvedFirst.json?.outcome, "solved");
    assertNoHidden(solvedFirst.json);
    await assertStored("emoji-1", "solved", "green", EMOJI_SOLVED_POINTS);

    const third = await signIn("emoji-3", "Guess Three");
    const mid = await playEmoji(third.token, wrong.slice(0, 2));
    assert.equal(mid.status, 200, mid.text);
    assert.equal(mid.json?.status, "in_progress");
    assert.equal(mid.json?.guesses_used, 2);
    assert.equal(mid.json?.max_guesses, 6);
    assert.equal(mid.json?.result, undefined);
    assert.equal(mid.json?.box, undefined);
    const solvedThird = await playEmoji(third.token, [answer], 2);
    assert.equal(solvedThird.json?.box, "green");
    assert.equal(solvedThird.json?.result, "✓");
    await assertStored("emoji-3", "solved", "green", 3);

    const sixth = await signIn("emoji-6", "Guess Six");
    const solvedSixth = await playEmoji(sixth.token, [...wrong.slice(0, 5), answer]);
    assert.equal(solvedSixth.json?.box, "green");
    assert.equal(solvedSixth.json?.result, "✓");
    await assertStored("emoji-6", "solved", "green", 3);

    const miss = await signIn("emoji-x", "Missed Six");
    const missed = await playEmoji(miss.token, wrong.slice(0, 6));
    assert.equal(missed.json?.box, "red");
    assert.equal(missed.json?.result, EMOJI_MISSED_LABEL);
    assert.equal(missed.json?.result, "✗");
    assert.equal(missed.json?.outcome, "missed");
    await assertStored("emoji-x", "missed", "red", 0);

    const day = await api("GET", "/api/day", { token: first.token, guild: "111" });
    const games = day.json?.games as { emoji: { box?: string; status?: string } };
    assert.equal(games.emoji.box, "green");
    assert.equal(games.emoji.status, "finished");
    assertNoHidden(day.json);

    const board = await scoreboard("111", "today");
    const solvedRow = board.rows.find((row) => row.player.display_name === "Guess One");
    const missedRow = board.rows.find((row) => row.player.display_name === "Missed Six");
    assert.equal(solvedRow?.boxes[2], "green");
    assert.equal(missedRow?.boxes[2], "red");
    const text = formatRows(board.rows);
    assert.equal(text.includes(EMOJI_SOLVED_TEXT), true, text);
    assert.equal(text.includes(EMOJI_MISSED_TEXT), true, text);
    assert.equal(text.includes("3/6"), false, text);
    assert.equal(text.includes("X/6"), false, text);

    const summary = await summaryBody("111", board.date_pt, board.rows, board.puzzle_number);
    assert.equal(summary.includes("✅"), true, summary);
    assert.equal(summary.includes("❌"), true, summary);

    const live = await windowBoard("111", [first.player.id, miss.player.id]);
    assert.equal(live.rows[0]?.boxes[2], "green");
    assert.equal(live.rows[1]?.boxes[2], "red");
    const liveCard = await renderChannelCard({
      puzzleNumber: live.puzzle_number,
      players: panelsFromRows(live.rows),
    });
    const livePng = PNG.sync.read(Buffer.from(liveCard.png));
    assertEmojiMark(livePng, liveCard.layout.panels[0]?.boxes[2], "green");
    assertEmojiMark(livePng, liveCard.layout.panels[1]?.boxes[2], "red");

    const recapCard = await renderChannelCard({
      puzzleNumber: board.puzzle_number,
      players: panelsFromRows(board.rows),
    });
    const recapPng = PNG.sync.read(Buffer.from(recapCard.png));
    const recapSolved = recapCard.layout.panels.find((_, index) => board.rows[index]?.player.display_name === "Guess One");
    const recapMissed = recapCard.layout.panels.find((_, index) => board.rows[index]?.player.display_name === "Missed Six");
    assertEmojiMark(recapPng, recapSolved?.boxes[2], "green");
    assertEmojiMark(recapPng, recapMissed?.boxes[2], "red");

    const mock = await startDiscordMock();
    process.env.DISCORD_API_BASE = mock.url;
    process.env.DISCORD_BOT_TOKEN = "test-bot-token";
    try {
      const shared = await share(first.token, "emoji");
      assert.equal(shared.status, 200, shared.text);
      const posted = mock.messages.at(-1) ?? "";
      assert.match(posted, /Emoji 🟩 ✓/);
      assert.equal(posted.includes("1/6"), false, posted);
      const dayShare = await share(first.token, "day");
      assert.equal(dayShare.status, 200, dayShare.text);
      assert.equal((mock.messages.at(-1) ?? "").includes("✅"), true);
    } finally {
      delete process.env.DISCORD_API_BASE;
      delete process.env.DISCORD_BOT_TOKEN;
      await mock.close();
    }
  });

  it("sums stored games.points on today, week, month, and all, and keeps prior Emoji points", async () => {
    const { today } = await loadCorpus();
    const answer = await emojiAnswer(today);
    const ada = await signIn("emoji-ada", "Ada Points");
    const boa = await signIn("emoji-boa", "Boa Points");
    await sql().all(`UPDATE memberships SET joined_at = $1 WHERE guild_id = '111'`, [`${addDays(today, -40)}T12:00:00Z`]);

    await playEmoji(ada.token, [answer]);
    await api("POST", "/api/game/classic/guess", {
      token: boa.token,
      guild: "111",
      body: { index: 0, guess_id: await classicAnswer(today) },
    });

    const yesterday = addDays(today, -1);
    const puzzle = await sql().one<{ id: string; puzzle_number: number | null }>(
      `SELECT id, puzzle_number FROM puzzles WHERE mode = 'emoji' AND day = $1`,
      [yesterday],
    );
    assert.ok(puzzle?.id);
    const inserted = await sql().one<{ id: string }>(
      `INSERT INTO games (player_id, guild_id, mode, day, puzzle_id, puzzle_number, status, box, points, snapshot, finished_at)
       VALUES ($1, '111', 'emoji', $2, $3, $4, 'solved', 'yellow', 4, '{"kind":"emoji"}'::jsonb, now())
       RETURNING id`,
      [ada.player.id, yesterday, puzzle?.id, puzzle?.puzzle_number],
    );
    assert.ok(inserted?.id);
    for (const index of [0, 1, 2]) {
      await sql().all(`INSERT INTO guesses (game_id, index, guess, feedback) VALUES ($1, $2, $3, $4::jsonb)`, [
        inserted.id,
        index,
        index === 2 ? "historical-answer" : `historical-miss-${index}`,
        JSON.stringify({ type: "emoji", correct: index === 2 }),
      ]);
    }

    const todayAda = await pointsFor(ada.player.id, today, today);
    const todayBoa = await pointsFor(boa.player.id, today, today);
    assert.equal(todayAda, 3);
    assert.equal(todayBoa, 6);

    const leaders = await api("GET", "/api/leaderboard?period=today", { token: ada.token, guild: "111" });
    assertNoHidden(leaders.json);
    const todayRows = leaders.json?.rows as Array<{ player: { display_name: string }; boxes: string[] }>;
    assert.equal(todayRows[0]?.player.display_name, "Boa Points");
    assert.equal(todayRows[1]?.player.display_name, "Ada Points");
    assert.equal(todayRows[1]?.boxes[2], "green");

    const week = pacificWeek(today);
    const month = pacificMonth(today);
    for (const period of ["today", "week", "month", "all"] as const) {
      const range =
        period === "today"
          ? { start: today, end: today }
          : period === "week"
            ? week
            : period === "month"
              ? month
              : undefined;
      const board = await leaderboard("111", period);
      const adaBoard = board.rows.find((row) => row.player.display_name === "Ada Points");
      const boaBoard = board.rows.find((row) => row.player.display_name === "Boa Points");
      assert.ok(adaBoard && boaBoard, period);
      const adaSum = await pointsFor(ada.player.id, range?.start, range?.end);
      const boaSum = await pointsFor(boa.player.id, range?.start, range?.end);
      if (period === "today") {
        assert.equal(adaSum, 3);
        assert.equal(boaSum, 6);
        assert.equal(board.rows[0]?.player.display_name, "Boa Points");
      } else {
        const includesYesterday = !range || (yesterday >= range.start && yesterday <= range.end);
        assert.equal(adaSum, includesYesterday ? 7 : 3, period);
        assert.equal(boaSum, 6, period);
        if (includesYesterday) assert.equal(board.rows[0]?.player.display_name, "Ada Points", period);
      }
    }

    const stored = await sql().one<{ points: number; box: string }>(
      `SELECT points, box FROM games WHERE player_id = $1 AND mode = 'emoji' AND day = $2`,
      [ada.player.id, yesterday],
    );
    assert.equal(stored?.points, 4);
    assert.equal(stored?.box, "yellow");
    const painted = await scoreboard("111", "yesterday");
    const adaYesterday = painted.rows.find((row) => row.player.display_name === "Ada Points");
    assert.equal(adaYesterday?.boxes[2], "green");
    assert.equal(formatRows(painted.rows).includes("✅"), true);
  });
});

async function emojiAnswer(day: string): Promise<string> {
  const puzzle = await sql().one<{ payload: { characterId?: string } | string }>(
    `SELECT payload FROM puzzles WHERE mode = 'emoji' AND day = $1`,
    [day],
  );
  const payload = typeof puzzle?.payload === "string" ? JSON.parse(puzzle.payload) : puzzle?.payload;
  if (!payload?.characterId) throw new Error("emoji answer missing");
  return payload.characterId;
}

async function classicAnswer(day: string): Promise<string> {
  const puzzle = await sql().one<{ payload: { characterId?: string } | string }>(
    `SELECT payload FROM puzzles WHERE mode = 'classic' AND day = $1`,
    [day],
  );
  const payload = typeof puzzle?.payload === "string" ? JSON.parse(puzzle.payload) : puzzle?.payload;
  if (!payload?.characterId) throw new Error("classic answer missing");
  return payload.characterId;
}

async function playEmoji(token: string, guesses: string[], start = 0) {
  let last: Awaited<ReturnType<typeof api>> | undefined;
  for (const [offset, guess] of guesses.entries()) {
    last = await api("POST", "/api/game/emoji/guess", {
      token,
      guild: "111",
      body: { index: start + offset, guess_id: guess },
    });
    assert.equal(last.status, 200, last.text);
  }
  if (!last) throw new Error("no emoji guess");
  return last;
}

async function assertStored(discordUserId: string, status: string, box: string, points: number): Promise<void> {
  const row = await sql().one<{ status: string; box: string; points: number }>(
    `SELECT g.status, g.box, g.points
     FROM games g JOIN players p ON p.id = g.player_id
     WHERE p.discord_user_id = $1 AND g.mode = 'emoji' AND g.guild_id = '111'`,
    [discordUserId],
  );
  assert.equal(row?.status, status);
  assert.equal(row?.box, box);
  assert.equal(row?.points, points);
}

async function pointsFor(playerId: string, start?: string, end?: string): Promise<number> {
  const row = start && end
    ? await sql().one<{ points: number }>(
        `SELECT COALESCE(SUM(points), 0)::int AS points FROM games
         WHERE player_id = $1 AND guild_id = '111' AND status IN ('solved', 'missed') AND day >= $2 AND day <= $3`,
        [playerId, start, end],
      )
    : await sql().one<{ points: number }>(
        `SELECT COALESCE(SUM(points), 0)::int AS points FROM games
         WHERE player_id = $1 AND guild_id = '111' AND status IN ('solved', 'missed')`,
        [playerId],
      );
  return Number(row?.points ?? 0);
}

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

function assertEmojiMark(
  png: PNG,
  box: { fillX: number; fillY: number; x: number; y: number; w: number; h: number } | undefined,
  color: "green" | "red",
): void {
  assert.ok(box);
  assert.ok(near(pixel(png, box.fillX, box.fillY), CHANNEL_PALETTE[color]), color);
  const markX = color === "green" ? box.x + box.w * 0.44 : box.x + box.w * 0.5;
  const markY = color === "green" ? box.y + box.h * 0.7 : box.y + box.h * 0.5;
  const mark = pixel(png, markX, markY);
  const expected = color === "green" ? [0xf7, 0xff, 0xf9] : [0xff, 0xf6, 0xf4];
  assert.ok(
    Math.abs(mark[0] - expected[0]) <= 40 && Math.abs(mark[1] - expected[1]) <= 40 && Math.abs(mark[2] - expected[2]) <= 40,
    `${color} mark ${mark.join(",")}`,
  );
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
