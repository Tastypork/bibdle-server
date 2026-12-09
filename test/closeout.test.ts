import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql, closePool } from "../src/db.ts";
import { runScheduledCloseOut } from "../src/game/closeout.ts";
import { addDays, laDateString, laHour, laMidnightUtc } from "../src/time.ts";
import { ANSWER_NAME, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";
import { startDiscordMock } from "./discord-mock.ts";

useDatabase();

describe("close-out", () => {
  it("does not open the database off the Pacific midnight hour", async () => {
    const saved = process.env.DATABASE_URL;
    await closePool();
    process.env.DATABASE_URL = "postgres://canary-off-hour-db@127.0.0.1:1/nope";
    try {
      const off = new Date("2026-07-15T08:05:00Z");
      assert.notEqual(laHour(off), 0);
      const result = await runScheduledCloseOut(off);
      assert.deepEqual(result, { acted: false, summarized: 0 });
    } finally {
      process.env.DATABASE_URL = saved;
      await closePool();
    }
  });

  it("closes yesterday's open games at LA midnight and posts a summary without points", async () => {
    const mock = await startDiscordMock();
    process.env.DISCORD_API_BASE = mock.url;
    process.env.DISCORD_BOT_TOKEN = "test-bot-token";
    try {
      const { today } = await loadCorpus();
      const { token, player } = await signIn();
      const wrong = await api("POST", "/api/game/quote/guess", {
        token,
        guild: "111",
        body: { index: 0, guess_id: "nilo-1" },
      });
      assert.equal(wrong.status, 200, wrong.text);
      const yesterday = addDays(today, -1);
      const puzzle = await sql().one<{ id: string }>(`SELECT id FROM puzzles WHERE mode = 'emoji' AND day = $1`, [yesterday]);
      await sql().all(
        `INSERT INTO games (player_id, mode, day, puzzle_id, status, points, snapshot)
         VALUES ($1, 'emoji', $2, $3, 'open', 0, '{"kind":"emoji"}'::jsonb)`,
        [player.id, yesterday, puzzle?.id],
      );
      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      assert.equal(laHour(midnight), 0);
      assert.equal(laDateString(midnight), addDays(today, 1));
      const result = await runScheduledCloseOut(midnight);
      assert.equal(result.acted, true);
      const quote = await sql().one<{ status: string; box: string; points: number; closed_by_reset: boolean }>(
        `SELECT status, box, points, closed_by_reset FROM games WHERE mode = 'quote'`,
      );
      assert.equal(quote?.status, "missed");
      assert.equal(quote?.box, "red");
      assert.equal(quote?.points, 0);
      assert.equal(quote?.closed_by_reset, true);
      const empty = await sql().one<{ count: number }>(`SELECT count(*)::int AS count FROM games WHERE mode = 'emoji'`);
      assert.equal(Number(empty?.count), 0);
      assert.ok(result.summarized >= 1);
      const posted = mock.messages.map(payloadText).join("\n");
      assert.equal(posted.includes(ANSWER_NAME), true);
      assert.equal(/\bpoints\b/i.test(posted), false);
      assert.match(posted, /Play now!/);
      assert.equal(posted.includes("best score"), false);
      assert.equal(posted.includes("Fill your row"), false);
    } finally {
      delete process.env.DISCORD_API_BASE;
      delete process.env.DISCORD_BOT_TOKEN;
      await mock.close();
    }
  });
});

function payloadText(raw: string): string {
  const marker = 'name="payload_json"';
  const at = raw.indexOf(marker);
  if (at < 0) return raw;
  const start = raw.indexOf("{", at);
  const crlf = raw.indexOf("\r\n--", start);
  const lf = raw.indexOf("\n--", start);
  const ends = [crlf, lf].filter((index) => index >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : raw.length;
  return raw.slice(start, end);
}
