import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import { playerLabel } from "../src/auth/names.ts";
import { ensureMembership, upsertPlayer } from "../src/auth/players.ts";
import { newSession } from "../src/auth/tokens.ts";
import { runScheduledCloseOut } from "../src/game/closeout.ts";
import { addDays, laDateString, laMidnightUtc } from "../src/time.ts";
import { handleRequest } from "../src/api/router.ts";
import { sql } from "../src/db.ts";
import { resetDiscordRateLimits } from "../src/discord/api.ts";
import { BOARD_REPOST_AFTER_MINUTES, boardIsDue, publishLiveEmbed, refreshLiveEmbed, resetLiveEmbedQueue, setLiveEmbedDebounce } from "../src/discord/live.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { ANSWER_ID, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

type Hit = { method: string; path: string; body: string };
type Reply = { status: number; json: unknown };

const savedEnv = new Map<string, string | undefined>();
const keys = nacl.sign.keyPair();

function rememberEnv(name: string, value: string | undefined): void {
  if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  resetLiveEmbedQueue();
  setLiveEmbedDebounce(50);
  resetDiscordRateLimits();
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnv.clear();
});

function startMock(
  handle?: (hit: Hit) => Reply | undefined | Promise<Reply | undefined>,
): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const hit: Hit = { method: req.method ?? "GET", path: url.pathname, body: Buffer.concat(chunks).toString("utf8") };
    hits.push(hit);
    if (handle) {
      const handled = await handle(hit);
      if (handled) return send(res, handled);
    }
    const member = url.pathname.match(/\/users\/@me\/guilds\/([^/]+)\/member$/);
    const auth = req.headers.authorization ?? "";
    if (member && req.method === "GET") {
      if (member[1] !== "111") return send(res, { status: 404, json: { message: "unknown guild" } });
      if (auth.includes("token-user-2")) {
        return send(res, {
          status: 200,
          json: { nick: null, user: { id: "user-2", username: "enigma", global_name: "E.Nigma" } },
        });
      }
      return send(res, {
        status: 200,
        json: { nick: "!", user: { id: "user-1", username: "tasty", global_name: "Tastypork" } },
      });
    }
    if (hit.method === "POST" && /\/channels\/[^/]+\/messages$/.test(hit.path)) {
      seq += 1;
      return send(res, { status: 200, json: { id: `msg-${seq}` } });
    }
    if (hit.method === "PATCH" && /\/channels\/[^/]+\/messages\/[^/]+$/.test(hit.path)) {
      return send(res, { status: 200, json: { id: hit.path.split("/").pop() } });
    }
    return send(res, { status: 200, json: { id: "follow-up" } });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/api/v10`,
        hits,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

function send(res: ServerResponse, reply: Reply): void {
  res.writeHead(reply.status, { "content-type": "application/json" });
  res.end(JSON.stringify(reply.json));
}

function useBot(mockUrl: string): void {
  rememberEnv("DISCORD_API_BASE", mockUrl);
  rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
  rememberEnv("DISCORD_PUBLIC_KEY", Buffer.from(keys.publicKey).toString("hex"));
  setLiveEmbedDebounce(0);
}

function posts(hits: Hit[], channelId: string): Hit[] {
  return hits.filter((hit) => hit.method === "POST" && hit.path === `/api/v10/channels/${channelId}/messages`);
}

function edits(hits: Hit[], channelId: string): Hit[] {
  return hits.filter((hit) => hit.method === "PATCH" && hit.path.startsWith(`/api/v10/channels/${channelId}/messages/`));
}

function payloadText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return String((JSON.parse(trimmed) as { content?: string }).content ?? "");
  const marker = 'name="payload_json"';
  const at = raw.indexOf(marker);
  const start = raw.indexOf("{", at);
  const crlf = raw.indexOf("\r\n--", start);
  const lf = raw.indexOf("\n--", start);
  const ends = [crlf, lf].filter((index) => index >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : raw.length;
  return String((JSON.parse(raw.slice(start, end).trim()) as { content?: string }).content ?? "");
}

async function interact(body: unknown): Promise<void> {
  const raw = JSON.stringify(body);
  const signed = signDiscordBody(raw, keys.secretKey);
  const pending: Promise<unknown>[] = [];
  await handleRequest(
    new Request("http://bibdle.test/api/interactions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature-ed25519": signed.signature,
        "x-signature-timestamp": signed.timestamp,
      },
      body: raw,
    }),
    { waitUntil(promise) { pending.push(promise); } },
  );
  await Promise.all(pending);
}

function launch(nick: string | null, guildId = "111", channelId = "222") {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    channel_id: channelId,
    channel: { id: channelId, type: 0 },
    member: { nick, user: { id: "user-1", username: "tasty", global_name: "Tastypork", avatar: null } },
    data: { name: "launch", type: 4 },
  };
}

/** Guess the way the web client does: guild and channel in the JSON body, no channel_type. */
async function guess(token: string, game: string, guessId: string, guildId = "111", channelId = "222", index = 0) {
  const response = await handleRequest(
    new Request(`http://bibdle.test/api/game/${game}/guess`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ index, guess_id: guessId, guild_id: guildId, channel_id: channelId }),
    }),
  );
  const text = await response.text();
  return { status: response.status, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
}

async function liveRow(channelId = "222") {
  return sql().one<{ message_id: string | null; created_at: Date | null; last_op: string | null }>(
    `SELECT message_id, created_at, last_op FROM live_embeds WHERE guild_id = '111' AND channel_id = $1`,
    [channelId],
  );
}

const T0 = new Date("2026-12-09T18:00:00.000Z");
const MINUTE = 60_000;

describe("player names", () => {
  it("uses the server nickname, then the global name, then the username", () => {
    assert.equal(playerLabel({ nickname: "!", globalName: "Tastypork", username: "tasty", inGuild: true }), "!");
    assert.equal(playerLabel({ nickname: null, globalName: "Tastypork", username: "tasty", inGuild: true }), "Tastypork");
    assert.equal(playerLabel({ nickname: "  ", globalName: null, username: "tasty", inGuild: true }), "tasty");
    assert.equal(playerLabel({ nickname: "!", globalName: "Tastypork", username: "tasty", inGuild: false }), "Tastypork");
    assert.equal(playerLabel({ nickname: "!", globalName: null, username: "tasty", inGuild: false }), "tasty");
    assert.equal(BOARD_REPOST_AFTER_MINUTES, 10);
    assert.equal(boardIsDue(T0, new Date(T0.getTime() + 10 * MINUTE - 1)), false);
    assert.equal(boardIsDue(T0, new Date(T0.getTime() + 10 * MINUTE)), true);
    assert.equal(boardIsDue(null, T0), true);
  });
});

describe("live board after a wipe", () => {
  it("recreates the guild, launch channel, and membership, then edits the same message", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      const kept = await signIn("user-1", "Tastypork", "111");
      await sql().all(`DELETE FROM live_embeds WHERE guild_id = '111'`);
      await sql().all(`DELETE FROM memberships WHERE guild_id = '111'`);
      await sql().all(`DELETE FROM guilds WHERE guild_id = '111'`);
      const finished = await guess(kept.token, "classic", ANSWER_ID);
      assert.equal(finished.status, 200, finished.text);
      assert.equal(finished.json?.status, "finished");
      const guild = await sql().one<{ last_launch_channel_id: string }>(
        `SELECT last_launch_channel_id FROM guilds WHERE guild_id = '111'`,
      );
      assert.equal(guild?.last_launch_channel_id, "222");
      const member = await sql().one<{ active: boolean; nickname: string | null }>(
        `SELECT active, nickname FROM memberships WHERE guild_id = '111' AND player_id = $1`,
        [kept.player.id],
      );
      assert.equal(member?.active, true);
      assert.equal(member?.nickname, "!");
      const score = await api("GET", "/api/scoreboard?day=today", { token: kept.token, guild: "111" });
      const scoreRows = score.json?.rows as Array<{ player: { display_name: string } }>;
      assert.equal(scoreRows[0]?.player.display_name, "!");
      const leaders = await api("GET", "/api/leaderboard?period=today", { token: kept.token, guild: "111" });
      const leaderRows = leaders.json?.rows as Array<{ player: { display_name: string } }>;
      assert.equal(leaderRows[0]?.player.display_name, "!");
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(payloadText(posts(mock.hits, "222")[0]?.body ?? ""), "! is playing");
      const created = await liveRow();
      assert.equal(created?.message_id, "msg-1");
      assert.equal(created?.last_op, "create");

      const again = await guess(kept.token, "verse", "genesis");
      assert.equal(again.status, 200, again.text);
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222")[0]?.path.endsWith("/msg-1"), true);
      const edited = await liveRow();
      assert.equal(edited?.message_id, "msg-1");
      assert.equal(edited?.last_op, "edit");
      assert.equal(edited?.created_at?.getTime(), created?.created_at?.getTime());
      assert.match(payloadText(edits(mock.hits, "222")[0]?.body ?? ""), /! is playing/);
      assert.equal(payloadText(edits(mock.hits, "222")[0]?.body ?? "").includes("Tastypork"), false);
    } finally {
      await mock.close();
    }
  });

  it("creates a membership for a clean session and keeps one message for two players", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      const session = newSession({
        discordUserId: "user-1",
        name: "Tastypork",
        avatar: null,
        accessToken: "token-user-1",
        expiresInSeconds: 3600,
      });
      await upsertPlayer("user-1", "Tastypork", null, "tasty");
      const first = await guess(session.token, "classic", ANSWER_ID);
      assert.equal(first.status, 200, first.text);
      const ada = await signIn("user-2", "E.Nigma", "111");
      const second = await guess(ada.token, "classic", ANSWER_ID);
      assert.equal(second.status, 200, second.text);
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(payloadText(edits(mock.hits, "222")[0]?.body ?? ""), "! and E.Nigma are playing");
      const row = await liveRow();
      assert.equal(row?.message_id, "msg-1");
    } finally {
      await mock.close();
    }
  });

  it("posts on Launch and edits that message when a guess finishes, using the nickname", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      await interact(launch("!"));
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 0);
      const session = newSession({
        discordUserId: "user-1",
        name: "Tastypork",
        avatar: null,
        accessToken: "token-user-1",
        expiresInSeconds: 3600,
      });
      const finished = await guess(session.token, "classic", ANSWER_ID);
      assert.equal(finished.status, 200, finished.text);
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(payloadText(edits(mock.hits, "222")[0]?.body ?? ""), "! is playing");
      const account = await sql().one<{ display_name: string; username: string }>(
        `SELECT display_name, username FROM players WHERE discord_user_id = 'user-1'`,
      );
      assert.equal(account?.display_name, "Tastypork");
      assert.equal(account?.username, "tasty");
      const nick = await sql().one<{ nickname: string }>(
        `SELECT nickname FROM memberships m JOIN players p ON p.id = m.player_id WHERE p.discord_user_id = 'user-1' AND m.guild_id = '111'`,
      );
      assert.equal(nick?.nickname, "!");

      await interact(launch("Zap"));
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 2);
      assert.equal(payloadText(edits(mock.hits, "222").at(-1)?.body ?? ""), "Zap is playing");
      const renamed = await sql().one<{ nickname: string }>(
        `SELECT nickname FROM memberships m JOIN players p ON p.id = m.player_id WHERE p.discord_user_id = 'user-1' AND m.guild_id = '111'`,
      );
      assert.equal(renamed?.nickname, "Zap");
    } finally {
      await mock.close();
    }
  });

  it("stores a follow-up id and edits it instead of posting again", async () => {
    await loadCorpus();
    const mock = await startMock((hit) => {
      if (hit.method === "POST" && hit.path.includes("/channels/")) {
        return { status: 403, json: { code: 50013, message: "Missing Permissions" } };
      }
      if (hit.method === "POST" && hit.path.includes("/webhooks/")) return { status: 200, json: { id: "follow-1" } };
      if (hit.method === "PATCH") return { status: 200, json: { id: hit.path.split("/").pop() } };
      return { status: 200, json: { id: "other" } };
    });
    useBot(mock.url);
    try {
      await interact(launch("!"));
      const created = await liveRow();
      assert.equal(created?.message_id, "follow-1");
      assert.equal(created?.last_op, "fallback");
      const session = newSession({
        discordUserId: "user-1",
        name: "Tastypork",
        avatar: null,
        accessToken: "token-user-1",
        expiresInSeconds: 3600,
      });
      const finished = await guess(session.token, "classic", ANSWER_ID);
      assert.equal(finished.status, 200, finished.text);
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(mock.hits.filter((hit) => hit.method === "POST" && hit.path.includes("/webhooks/")).length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222")[0]?.path.endsWith("/follow-1"), true);
      const edited = await liveRow();
      assert.equal(edited?.message_id, "follow-1");
    } finally {
      await mock.close();
    }
  });
});

describe("ten minute board repost", () => {
  it("edits before 10 minutes and posts a new board at 10:00, then edits that one", async () => {
    const mock = await startMock();
    useBot(mock.url);
    try {
      await sql().all(`INSERT INTO guilds (guild_id, last_launch_channel_id) VALUES ('111', '222')`);
      await refreshLiveEmbed("111", "222", { now: T0 });
      const first = await liveRow();
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(first?.message_id, "msg-1");
      assert.equal(first?.created_at?.toISOString(), T0.toISOString());

      const at9 = new Date(T0.getTime() + 9 * MINUTE);
      await refreshLiveEmbed("111", "222", { now: at9 });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222")[0]?.path.endsWith("/msg-1"), true);
      assert.equal((await liveRow())?.created_at?.toISOString(), T0.toISOString());

      const almost = new Date(T0.getTime() + 10 * MINUTE - 1);
      await refreshLiveEmbed("111", "222", { now: almost });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 2);

      const at10 = new Date(T0.getTime() + 10 * MINUTE);
      await refreshLiveEmbed("111", "222", { now: at10 });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 2);
      const replaced = await liveRow();
      assert.equal(replaced?.message_id, "msg-2");
      assert.equal(replaced?.created_at?.toISOString(), at10.toISOString());
      assert.equal(mock.hits.some((hit) => hit.method === "DELETE"), false);

      const next = new Date(at10.getTime() + MINUTE);
      await refreshLiveEmbed("111", "222", { now: next });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 3);
      assert.equal(edits(mock.hits, "222").at(-1)?.path.endsWith("/msg-2"), true);
      assert.equal((await liveRow())?.created_at?.toISOString(), at10.toISOString());
      assert.equal((await liveRow())?.message_id, "msg-2");
    } finally {
      await mock.close();
    }
  });

  it("checks the clock when a debounced batch is sent", async () => {
    const mock = await startMock();
    useBot(mock.url);
    setLiveEmbedDebounce(40);
    try {
      await sql().all(`INSERT INTO guilds (guild_id, last_launch_channel_id) VALUES ('111', '222')`);
      await refreshLiveEmbed("111", "222", { now: T0 });
      const early = refreshLiveEmbed("111", "222", { now: new Date(T0.getTime() + 9 * MINUTE) });
      const boundary = refreshLiveEmbed("111", "222", { now: new Date(T0.getTime() + 10 * MINUTE) });
      await early;
      await boundary;
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 0);
      assert.equal((await liveRow())?.message_id, "msg-2");
    } finally {
      await mock.close();
    }
  });

  it("posts a new board at minute 11 and edits that board on the next play", async () => {
    const mock = await startMock();
    useBot(mock.url);
    try {
      await sql().all(`INSERT INTO guilds (guild_id) VALUES ('111')`);
      await refreshLiveEmbed("111", "222", { now: T0 });
      const at11 = new Date(T0.getTime() + 11 * MINUTE);
      await refreshLiveEmbed("111", "222", { now: at11 });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 0);
      const current = await liveRow();
      assert.equal(current?.message_id, "msg-2");
      assert.equal(current?.created_at?.toISOString(), at11.toISOString());
      await refreshLiveEmbed("111", "222", { now: new Date(at11.getTime() + MINUTE) });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222")[0]?.path.endsWith("/msg-2"), true);
      assert.equal((await liveRow())?.created_at?.toISOString(), at11.toISOString());
    } finally {
      await mock.close();
    }
  });

  it("posts again at minute 2 when Discord says the current board was deleted", async () => {
    let postsSeen = 0;
    const mock = await startMock((hit) => {
      if (hit.method === "PATCH") return { status: 404, json: { code: 10008, message: "Unknown Message" } };
      if (hit.method === "POST" && /\/messages$/.test(hit.path)) {
        postsSeen += 1;
        return { status: 200, json: { id: postsSeen === 1 ? "msg-old" : "msg-new" } };
      }
      return { status: 200, json: { id: "other" } };
    });
    useBot(mock.url);
    try {
      await sql().all(`INSERT INTO guilds (guild_id) VALUES ('111')`);
      await refreshLiveEmbed("111", "222", { now: T0 });
      const at2 = new Date(T0.getTime() + 2 * MINUTE);
      await refreshLiveEmbed("111", "222", { now: at2 });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 1);
      const row = await liveRow();
      assert.equal(row?.message_id, "msg-new");
      assert.equal(row?.created_at?.toISOString(), at2.toISOString());
      assert.equal(mock.hits.some((hit) => hit.method === "DELETE"), false);
    } finally {
      await mock.close();
    }
  });

  it("does not let a second instance post another board when the window has expired", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let postsSeen = 0;
    const mock = await startMock(async (hit) => {
      if (hit.method === "POST" && /\/messages$/.test(hit.path)) {
        postsSeen += 1;
        if (postsSeen === 2) await gate;
        return { status: 200, json: { id: `msg-${postsSeen}` } };
      }
      return { status: 200, json: { id: hit.path.split("/").pop() } };
    });
    useBot(mock.url);
    try {
      await sql().all(`INSERT INTO guilds (guild_id) VALUES ('111')`);
      await refreshLiveEmbed("111", "222", { now: T0 });
      const later = new Date(T0.getTime() + 11 * MINUTE);
      const first = publishLiveEmbed("111", "222", later);
      await waitFor(() => postsSeen === 2);
      await publishLiveEmbed("111", "222", later);
      assert.equal(postsSeen, 2);
      release();
      await first;
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal((await liveRow())?.message_id, "msg-2");
    } finally {
      release();
      await mock.close();
    }
  });

  it("starts a new day's board after midnight Pacific and leaves yesterday's message", async () => {
    const mock = await startMock();
    useBot(mock.url);
    try {
      await sql().all(`INSERT INTO guilds (guild_id) VALUES ('111')`);
      const today = laDateString(T0);
      const nextDay = new Date(T0.getTime() + 24 * 60 * MINUTE);
      assert.notEqual(laDateString(nextDay), today);
      await refreshLiveEmbed("111", "222", { now: T0 });
      await refreshLiveEmbed("111", "222", { now: nextDay });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 0);
      const rows = await sql().all<{ day: string; message_id: string }>(
        `SELECT day::text AS day, message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222' ORDER BY day`,
      );
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0]?.message_id, rows[1]?.message_id);
      assert.equal(rows[0]?.message_id, "msg-1");
    } finally {
      await mock.close();
    }
  });
});

describe("board window membership", () => {
  it("adds a player at minute 9, and a new board at minute 11 lists only the new player, in arrival order", async () => {
    const mock = await startMock();
    useBot(mock.url);
    try {
      const ada = await upsertPlayer("ada", "Ada Window", null, "ada");
      const bo = await upsertPlayer("bo", "Bo Window", null, "bo");
      const cy = await upsertPlayer("cy", "Cy Window", null, "cy");
      await ensureMembership("111", ada.id);
      await ensureMembership("111", bo.id);
      await ensureMembership("111", cy.id);
      await refreshLiveEmbed("111", "222", { now: T0, playerId: ada.id });
      await refreshLiveEmbed("111", "222", { now: new Date(T0.getTime() + 9 * MINUTE), playerId: bo.id });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(payloadText(edits(mock.hits, "222")[0]?.body ?? ""), "Ada Window and Bo Window are playing");
      const firstOrder = await sql().all<{ discord_user_id: string }>(
        `SELECT p.discord_user_id FROM live_board_players b
         JOIN players p ON p.id = b.player_id
         WHERE b.guild_id = '111' AND b.channel_id = '222'
         ORDER BY b.ordinal`,
      );
      assert.deepEqual(
        firstOrder.map((row) => row.discord_user_id),
        ["ada", "bo"],
      );
      const kept = await liveRow();

      await refreshLiveEmbed("111", "222", { now: new Date(T0.getTime() + 11 * MINUTE), playerId: cy.id });
      assert.equal(posts(mock.hits, "222").length, 2);
      assert.equal(edits(mock.hits, "222").length, 1);
      assert.equal(payloadText(posts(mock.hits, "222").at(-1)?.body ?? ""), "Cy Window is playing");
      assert.notEqual((await liveRow())?.message_id, kept?.message_id);
      const secondOrder = await sql().all<{ discord_user_id: string }>(
        `SELECT p.discord_user_id FROM live_board_players b
         JOIN players p ON p.id = b.player_id
         WHERE b.guild_id = '111' AND b.channel_id = '222'
         ORDER BY b.ordinal`,
      );
      assert.deepEqual(
        secondOrder.map((row) => row.discord_user_id),
        ["cy"],
      );
    } finally {
      await mock.close();
    }
  });

  it("does nothing when someone who finished all five opens the app again", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      const { token, player } = await signIn("user-1", "Tastypork", "111");
      const today = laDateString(new Date());
      await sql().all(
        `INSERT INTO games (player_id, guild_id, mode, day, puzzle_id, puzzle_number, status, box, points, snapshot, finished_at)
         SELECT $1, '111', mode, day, id, puzzle_number, 'solved', 'green', 6, payload, now()
         FROM puzzles WHERE day = $2`,
        [player.id, today],
      );
      const day = await api("GET", "/api/day", { token, guild: "111" });
      assert.equal(day.status, 200, day.text);
      const game = await api("GET", "/api/game/classic", { token, guild: "111" });
      assert.equal(game.status, 200, game.text);
      await interact(launch("!"));
      assert.equal(posts(mock.hits, "222").length, 0);
      assert.equal(edits(mock.hits, "222").length, 0);
      const listed = await sql().one<{ count: number }>(
        `SELECT count(*)::int AS count FROM live_board_players WHERE guild_id = '111' AND player_id = $1`,
        [player.id],
      );
      assert.equal(Number(listed?.count), 0);
    } finally {
      await mock.close();
    }
  });

  it("includes every player who played that day in the nightly summary", async () => {
    await loadCorpus();
    const mock = await startMock((hit) => {
      if (hit.path.includes("/member")) return { status: 404, json: { message: "no" } };
      return undefined;
    });
    useBot(mock.url);
    try {
      const ada = await signIn("user-ada", "Ada Window", "111");
      const bo = await signIn("user-bo", "Bo Window", "111");
      const adaGuess = await guess(ada.token, "classic", ANSWER_ID);
      assert.equal(adaGuess.status, 200, adaGuess.text);
      const boGuess = await guess(bo.token, "classic", ANSWER_ID);
      assert.equal(boGuess.status, 200, boGuess.text);
      await refreshLiveEmbed("111", "222", { now: new Date(Date.now() + 11 * MINUTE), playerId: bo.player.id });
      assert.equal(payloadText(posts(mock.hits, "222").at(-1)?.body ?? ""), "Bo Window is playing");
      const today = laDateString(new Date());
      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      const before = mock.hits.length;
      await runScheduledCloseOut(midnight);
      const recap = mock.hits.slice(before).filter((hit) => hit.method === "POST" && hit.path.includes("/channels/"));
      assert.equal(recap.length, 1);
      const text = payloadText(recap[0]?.body ?? "");
      assert.match(text, /Ada Window/);
      assert.match(text, /Bo Window/);
    } finally {
      await mock.close();
    }
  });
});

function waitFor(ready: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (ready()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 2000) {
        clearInterval(timer);
        reject(new Error("timed out"));
      }
    }, 5);
  });
}
