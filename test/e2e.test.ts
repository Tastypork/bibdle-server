import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { readToken } from "../src/auth/tokens.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { sql } from "../src/db.ts";
import { addDays, laHour, laMidnightUtc } from "../src/time.ts";
import { ANSWER_ID, ANSWER_NAME, loadCorpus } from "./corpus.ts";
import { startDiscordMock } from "./discord-mock.ts";
import { api, assertNoHidden, useDatabase } from "./harness.ts";
import { startLocalServer } from "../src/local-server.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

describe("daily loop", () => {
  it("plays from a signed Discord interaction through reveal, squares, and the spoiler rule", async () => {
    const { today } = await loadCorpus();
    const mock = await startDiscordMock();
    const server = await startLocalServer(0);
    const keys = nacl.sign.keyPair();
    process.env.DISCORD_API_BASE = mock.url;
    process.env.DISCORD_BOT_TOKEN = "test-bot-token";
    process.env.DISCORD_PUBLIC_KEY = Buffer.from(keys.publicKey).toString("hex");
    process.env.DISCORD_CLIENT_SECRET = "test-client-secret";
    process.env.BIBDLE_SESSION_SECRET ??= "test-session-secret-value";
    try {
      const interaction = {
        type: 2,
        token: "interaction-token",
        guild_id: "111",
        channel_id: "222",
        member: { user: { id: "user-1", username: "ada", global_name: "Ada Player", avatar: null } },
        data: { name: "start", options: [{ name: "game", type: 3, value: "classic" }] },
      };
      const raw = JSON.stringify(interaction);
      const signed = signDiscordBody(raw, keys.secretKey);
      const started = await fetch(`${server.url}/api/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature-ed25519": signed.signature,
          "x-signature-timestamp": signed.timestamp,
        },
        body: raw,
      });
      assert.deepEqual(await started.json(), { type: 12 });
      await server.idle();
      assert.equal(mock.followUps.length, 0);
      assert.equal(JSON.stringify(mock.messages).includes(ANSWER_NAME), false);

      const bad = await fetch(`${server.url}/api/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature-ed25519": "00".repeat(64),
          "x-signature-timestamp": signed.timestamp,
        },
        body: raw,
      });
      assert.equal(bad.status, 401);

      const auth = await api("POST", "/api/auth/discord", { body: { code: "good-code" } });
      assert.equal(auth.status, 200, auth.text);
      const token = String(auth.json?.session_token);
      const stranger = await api("POST", "/api/auth/discord", { body: { code: "stranger-code" } });
      const denied = await api("GET", "/api/day", { token: String(stranger.json?.session_token), guild: "111" });
      assert.equal(denied.status, 403);
      assert.equal((denied.json?.error as { code: string }).code, "not_member");

      const day = await api("GET", "/api/day", { token, guild: "111" });
      assert.equal(day.status, 200, day.text);
      assert.equal(day.json?.date_pt, today);
      for (const [index, guessId] of [
        [0, "nilo-1"],
        [1, "pim-1"],
      ] as const) {
        const guess = await api("POST", "/api/game/classic/guess", { token, guild: "111", body: { index, guess_id: guessId } });
        assert.equal(guess.status, 200, guess.text);
        assert.equal(guess.text.includes(ANSWER_NAME), false);
        assertNoHidden(guess.json);
      }
      const solved = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        body: { index: 2, guess_id: ANSWER_ID },
      });
      assert.equal((solved.json?.reveal as { answer: string }).answer, ANSWER_NAME);
    assert.equal(JSON.stringify(solved.json?.reveal).includes("portrait_url"), false);
      assert.equal(solved.json?.box, "yellow");
      assertNoHidden(solved.json);
      assert.equal(JSON.stringify(mock.messages).includes(ANSWER_NAME), false);
      assert.match(mock.messages.join("\n"), /Ada Player is playing/);
      assert.match(mock.messages.join("\n"), /Play now!/);

      const quote = await api("POST", "/api/game/quote/guess", {
        token,
        guild: "111",
        body: { index: 0, guess_id: "nilo-1" },
      });
      assert.equal(quote.status, 200);
      assert.equal(quote.text.includes(ANSWER_NAME), false);

      const board = await api("GET", "/api/leaderboard?period=today", { token, guild: "111" });
      const rows = board.json?.rows as Array<{ player: { display_name: string } }>;
      assert.equal(rows[0].player.display_name, "Ada Player");
      assertNoHidden(board.json);
      const score = await fetch(`${server.url}/api/interactions`, {
        method: "POST",
        headers: signedHeaders(
          JSON.stringify({
            type: 2,
            token: "score-token",
            guild_id: "111",
            channel_id: "222",
            member: { user: { id: "user-1", username: "ada", global_name: "Ada Player" } },
            data: { name: "scoreboard" },
          }),
          keys.secretKey,
        ),
        body: JSON.stringify({
          type: 2,
          token: "score-token",
          guild_id: "111",
          channel_id: "222",
          member: { user: { id: "user-1", username: "ada", global_name: "Ada Player" } },
          data: { name: "scoreboard" },
        }),
      });
      assert.equal((await score.json()).type, 5);
      await server.idle();
      assert.match(JSON.stringify(mock.followUps.at(-1)), /Scoreboard/);
      assert.equal(JSON.stringify(mock.followUps.at(-1)).includes("points"), false);

      const practice = await api("POST", "/api/practice/classic/next", { body: { seen_ids: [`classic-${today}`, `classic-${addDays(today, 1)}`, "pool-classic"] } });
      const claims = readToken(String(practice.json?.practice_id), "practice");
      const row = await sql().one<{ day: string | null; practice_seed: boolean }>(
        `SELECT day::text AS day, practice_seed FROM puzzles WHERE id = $1`,
        [claims?.puzzleId],
      );
      assert.equal(row?.practice_seed === true || (row?.day !== null && (row?.day ?? "") < today), true);
      assert.equal(practice.text.includes(ANSWER_NAME), false);
      const practiceGuess = await api("POST", "/api/practice/classic/guess", {
        body: { practice_id: practice.json?.practice_id, entries: [], guess: "quo-1" },
      });
      assert.equal(practiceGuess.json?.reveal, undefined);

      const form = new FormData();
      form.set("guild_id", "111");
      form.set("channel_id", "222");
      form.set("game", "classic");
      form.set("image", new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }), "card.png");
      const shared = await fetch(`${server.url}/api/share`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      });
      assert.equal(shared.status, 200, await shared.text());
      const card = mock.messages.at(-1) ?? "";
      assert.match(card, /Bibdle #/);
      assert.equal(card.includes(ANSWER_NAME), false);
      assert.equal(card.includes("FAKE-DESCRIPTION-SENTINEL"), false);

      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      assert.equal(laHour(midnight), 0);
      const { runScheduledCloseOut } = await import("../src/game/closeout.ts");
      await runScheduledCloseOut(midnight);
      const closed = await sql().one<{ points: number; box: string }>(`SELECT points, box FROM games WHERE mode = 'quote'`);
      assert.equal(closed?.points, 0);
      assert.equal(closed?.box, "red");
      const summary = mock.messages.at(-1) ?? "";
      assert.equal(summary.includes(ANSWER_NAME), true);
      assert.equal(/\bpoints\b/i.test(summary), false);
    } finally {
      delete process.env.DISCORD_API_BASE;
      delete process.env.DISCORD_BOT_TOKEN;
      delete process.env.DISCORD_PUBLIC_KEY;
      delete process.env.DISCORD_CLIENT_SECRET;
      await server.close();
      await mock.close();
    }
  });
});

function signedHeaders(raw: string, secretKey: Uint8Array): Record<string, string> {
  const signed = signDiscordBody(raw, secretKey);
  return {
    "content-type": "application/json",
    "x-signature-ed25519": signed.signature,
    "x-signature-timestamp": signed.timestamp,
  };
}
