import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import { PNG } from "pngjs";
import { playerAvatar, readMemberName } from "../src/auth/names.ts";
import { ensureMembership, upsertPlayer } from "../src/auth/players.ts";
import { newSession, readToken } from "../src/auth/tokens.ts";
import { handleRequest } from "../src/api/router.ts";
import { sql } from "../src/db.ts";
import { resetDiscordRateLimits } from "../src/discord/api.ts";
import {
  defaultAvatarIndex,
  defaultAvatarUrl,
  globalAvatarUrl,
  guildAvatarUrl,
  isDiscordAvatarUrl,
  normalizeGlobalAvatar,
} from "../src/discord/avatar-url.ts";
import {
  CHANNEL_IMAGE_SCALE,
  placeholderColor,
  renderChannelCard,
  setAvatarLoader,
  setChannelImageRenderer,
  type ChannelPlayer,
} from "../src/discord/channel-image.ts";
import { refreshLiveEmbed, resetLiveEmbedQueue, setLiveEmbedDebounce, panelsFromRows } from "../src/discord/live.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { scoreboard, windowBoard } from "../src/game/boards.ts";
import { ANSWER_ID, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

/** Bigger than 2^53, so the default index only comes out right with BigInt. (id >> 22) % 6 === 4. */
const PLAIN_ID = "54043195545223168";
const GUILD_HASH = "aa11bb22";
const GLOBAL_HASH = "a_0abcde";
const GUILD_ONLY = "42";
const GLOBAL_ONLY = "77";
const FALLBACK_ID = "88";
const FALLBACK_GUILD = "bb22cc33";
const FALLBACK_GLOBAL = "11aa22bb";

const BLUE = [20, 60, 200] as const;
const ORANGE = [210, 120, 30] as const;
const PURPLE = [120, 40, 170] as const;
const GREEN = [20, 170, 70] as const;

describe("avatar choice", () => {
  it("prefers a guild avatar, then a global avatar, then Discord's default", () => {
    const guildOnly = readMemberName({
      nick: "Ada",
      avatar: GUILD_HASH,
      user: { id: GUILD_ONLY, username: "ada", global_name: "Ada", avatar: null },
    });
    assert.equal(guildOnly?.guildAvatar, GUILD_HASH);
    assert.equal(guildOnly?.globalAvatar, null);
    const guildChoice = playerAvatar({
      guildId: "111",
      userId: GUILD_ONLY,
      guildAvatar: guildOnly?.guildAvatar,
      globalAvatar: guildOnly?.globalAvatar,
      inGuild: true,
    });
    assert.equal(guildChoice.avatar, `https://cdn.discordapp.com/guilds/111/users/${GUILD_ONLY}/avatars/${GUILD_HASH}.png`);
    assert.deepEqual(guildChoice.chain, [guildChoice.avatar]);

    const globalOnly = readMemberName({
      avatar: null,
      user: { id: GLOBAL_ONLY, username: "bo", global_name: "Bo", avatar: GLOBAL_HASH },
    });
    assert.equal(globalOnly?.guildAvatar, null);
    assert.equal(globalOnly?.globalAvatar, GLOBAL_HASH);
    const globalChoice = playerAvatar({
      guildId: "111",
      userId: GLOBAL_ONLY,
      guildAvatar: globalOnly?.guildAvatar,
      globalAvatar: globalOnly?.globalAvatar,
      inGuild: true,
    });
    assert.equal(globalChoice.avatar, `https://cdn.discordapp.com/avatars/${GLOBAL_ONLY}/${GLOBAL_HASH}.png`);
    assert.equal(globalChoice.avatar?.endsWith(".png"), true);
    assert.equal(globalChoice.avatar?.includes(".gif"), false);
    assert.deepEqual(globalChoice.chain, [globalChoice.avatar]);

    const neither = readMemberName({
      avatar: null,
      user: { id: PLAIN_ID, username: "cy", global_name: null, avatar: null },
    });
    assert.equal(neither?.guildAvatar, null);
    assert.equal(neither?.globalAvatar, null);
    const plainChoice = playerAvatar({
      guildId: "111",
      userId: PLAIN_ID,
      guildAvatar: neither?.guildAvatar,
      globalAvatar: neither?.globalAvatar,
      inGuild: true,
    });
    assert.equal(plainChoice.avatar, null);
    assert.deepEqual(plainChoice.chain, []);
    assert.notEqual(Number(PLAIN_ID).toString(), PLAIN_ID);
    assert.equal(defaultAvatarIndex(PLAIN_ID), 4);
    assert.equal(defaultAvatarUrl(PLAIN_ID), "https://cdn.discordapp.com/embed/avatars/4.png");

    const direct = playerAvatar({
      guildId: "111",
      userId: GUILD_ONLY,
      guildAvatar: GUILD_HASH,
      globalAvatar: "abcdef",
      inGuild: false,
    });
    assert.equal(direct.chain.some((url) => url.includes("/guilds/")), false);
    assert.equal(direct.avatar, globalAvatarUrl(GUILD_ONLY, "abcdef"));
  });

  it("keeps an animated hash on a png URL and ignores a missing avatar field", () => {
    assert.equal(globalAvatarUrl(GLOBAL_ONLY, GLOBAL_HASH), `https://cdn.discordapp.com/avatars/${GLOBAL_ONLY}/${GLOBAL_HASH}.png`);
    assert.equal(
      guildAvatarUrl("111", GUILD_ONLY, GLOBAL_HASH),
      `https://cdn.discordapp.com/guilds/111/users/${GUILD_ONLY}/avatars/${GLOBAL_HASH}.png`,
    );
    assert.equal(guildAvatarUrl("111", GUILD_ONLY, "a_"), null);
    assert.equal(guildAvatarUrl("111", GUILD_ONLY, "../secret"), null);
    assert.equal(
      normalizeGlobalAvatar(GLOBAL_ONLY, `https://cdn.discordapp.com/avatars/${GLOBAL_ONLY}/${GLOBAL_HASH}.gif`),
      `https://cdn.discordapp.com/avatars/${GLOBAL_ONLY}/${GLOBAL_HASH}.png`,
    );
    assert.equal(isDiscordAvatarUrl(`https://cdn.discordapp.com/guilds/111/users/${GUILD_ONLY}/avatars/${GUILD_HASH}.png`), true);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com/banners/1/abc.png"), false);
    const partial = readMemberName({ nick: "Ada", user: { id: GUILD_ONLY, username: "ada", global_name: "Ada" } });
    assert.equal(partial?.guildAvatar, undefined);
    assert.equal(partial?.globalAvatar, undefined);
    assert.equal(readMemberName({ roles: [] }), undefined);
  });
});

describe("avatar render fallback", () => {
  afterEach(() => {
    setAvatarLoader(null);
    setChannelImageRenderer(null);
  });

  it("falls through a failed guild avatar to the global one, then the default, then a placeholder", async () => {
    const guildOnly = guildAvatarUrl("111", GUILD_ONLY, GUILD_HASH);
    const globalOnly = globalAvatarUrl(GLOBAL_ONLY, GLOBAL_HASH);
    const fallbackGuild = guildAvatarUrl("111", FALLBACK_ID, FALLBACK_GUILD);
    const fallbackGlobal = globalAvatarUrl(FALLBACK_ID, FALLBACK_GLOBAL);
    assert.ok(guildOnly && globalOnly && fallbackGuild && fallbackGlobal);
    const calls: string[] = [];
    setAvatarLoader(async (url) => {
      calls.push(url);
      if (url.includes(`/guilds/111/users/${FALLBACK_ID}/`)) throw new Error("avatar fetch failed");
      if (url.includes(`/guilds/111/users/${GUILD_ONLY}/`)) return solidPng(...BLUE);
      if (url.includes(`/avatars/${GLOBAL_ONLY}/`)) return solidPng(...ORANGE);
      if (url.includes(`/avatars/${FALLBACK_ID}/`)) return solidPng(...GREEN);
      if (url.includes("/embed/avatars/4.png")) return solidPng(...PURPLE);
      return null;
    });
    const players: ChannelPlayer[] = [
      player(GUILD_ONLY, guildOnly, [guildOnly]),
      player(GLOBAL_ONLY, globalOnly, [globalOnly]),
      player(PLAIN_ID, null, []),
      player(FALLBACK_ID, fallbackGuild, [fallbackGuild, fallbackGlobal]),
    ];
    const rendered = await renderChannelCard({ puzzleNumber: 18, players });
    assert.equal(rendered.png[0], 0x89);
    assert.equal(Buffer.from(rendered.png).includes(Buffer.from("points")), false);
    const png = decode(rendered.png);
    assert.ok(near(pixel(png, rendered.layout.panels[0]!.avatar.cx, rendered.layout.panels[0]!.avatar.cy), BLUE));
    assert.ok(near(pixel(png, rendered.layout.panels[1]!.avatar.cx, rendered.layout.panels[1]!.avatar.cy), ORANGE));
    assert.ok(near(pixel(png, rendered.layout.panels[2]!.avatar.cx, rendered.layout.panels[2]!.avatar.cy), PURPLE));
    assert.ok(near(pixel(png, rendered.layout.panels[3]!.avatar.cx, rendered.layout.panels[3]!.avatar.cy), GREEN));
    const fallbackGuildAt = calls.findIndex((url) => url.includes(`/guilds/111/users/${FALLBACK_ID}/`));
    const fallbackGlobalAt = calls.findIndex((url) => url.includes(`/avatars/${FALLBACK_ID}/`));
    assert.ok(fallbackGuildAt >= 0 && fallbackGlobalAt > fallbackGuildAt);
    assert.equal(calls.some((url) => url.includes(`/avatars/${FALLBACK_ID}/`) && url.includes(".gif")), false);
    assert.equal(calls.some((url) => url.includes(`${GLOBAL_HASH}.png`)), true);
    assert.equal(calls.some((url) => url.includes("/embed/avatars/4.png")), true);
    // 42, 77, and 88 all have default index 0. None of them should need it.
    assert.equal(calls.some((url) => url.includes("/embed/avatars/0.png")), false);

    setAvatarLoader(async () => {
      throw new Error("avatar fetch failed");
    });
    const broken = await renderChannelCard({
      puzzleNumber: 18,
      players: [player("500", guildAvatarUrl("111", "500", "abc123"), [guildAvatarUrl("111", "500", "abc123")!])],
    });
    assert.equal(broken.png[0], 0x89);
    const spot = broken.layout.panels[0]?.avatar;
    assert.ok(spot);
    assert.ok(near(pixel(decode(broken.png), spot.cx, spot.cy), placeholderColor("500")));
  });
});

describe("stored avatars on live boards and recap rows", () => {
  useDatabase();
  const keys = nacl.sign.keyPair();

  afterEach(() => {
    resetLiveEmbedQueue();
    setLiveEmbedDebounce(50);
    resetDiscordRateLimits();
    setAvatarLoader(null);
    setChannelImageRenderer(null);
    restoreEnv();
  });

  it("uses the avatar stored from the last interaction when a web guess carries no member", async () => {
    await loadCorpus();
    let refresh = false;
    const mock = await startMock((hit) => {
      const member = hit.path.match(/\/users\/@me\/guilds\/([^/]+)\/member$/);
      if (member && hit.method === "GET") {
        const token = hit.authorization.replace(/^Bearer\s+/i, "");
        const known = token.startsWith("token-") ? token.slice("token-".length) : "";
        if (member[1] !== "111" || !known) return { status: 404, json: { message: "unknown guild" } };
        if (refresh && known === GUILD_ONLY) {
          return {
            status: 200,
            json: {
              nick: "Guild Ada",
              avatar: "ff00aa11",
              user: { id: GUILD_ONLY, username: "gada", global_name: "Guild Ada", avatar: "bbbbcc" },
            },
          };
        }
        const names: Record<string, { username: string; globalName: string; nick: string }> = {
          [GUILD_ONLY]: { username: "gada", globalName: "Guild Ada", nick: "Guild Ada" },
          [GLOBAL_ONLY]: { username: "gbo", globalName: "Global Bo", nick: "Global Bo" },
          [PLAIN_ID]: { username: "pcy", globalName: "Plain Cy", nick: "Plain Cy" },
        };
        const person = names[known];
        if (!person) return { status: 404, json: { message: "unknown guild" } };
        return {
          status: 200,
          json: { nick: person.nick, user: { id: known, username: person.username, global_name: person.globalName } },
        };
      }
      return undefined;
    });
    useBot(mock.url, keys.publicKey);
    try {
      await interact(
        keys.secretKey,
        launch(GUILD_ONLY, "gada", "Guild Ada", null, GUILD_HASH),
      );
      await interact(keys.secretKey, launch(GLOBAL_ONLY, "gbo", "Global Bo", GLOBAL_HASH, null));
      await interact(keys.secretKey, launch(PLAIN_ID, "pcy", "Plain Cy", null, null));

      const storedGuild = await sql().one<{ guild_avatar: string | null }>(
        `SELECT m.guild_avatar FROM memberships m JOIN players p ON p.id = m.player_id
         WHERE p.discord_user_id = $1 AND m.guild_id = '111'`,
        [GUILD_ONLY],
      );
      const storedGlobal = await sql().one<{ avatar: string | null }>(
        `SELECT avatar FROM players WHERE discord_user_id = $1`,
        [GLOBAL_ONLY],
      );
      assert.equal(storedGuild?.guild_avatar, GUILD_HASH);
      assert.equal(storedGlobal?.avatar, globalAvatarUrl(GLOBAL_ONLY, GLOBAL_HASH));

      const guild = await sessionFor(GUILD_ONLY, "Guild Ada");
      const global = await sessionFor(GLOBAL_ONLY, "Global Bo");
      const plain = await sessionFor(PLAIN_ID, "Plain Cy");
      for (const session of [guild, global, plain]) {
        const body = JSON.stringify({ index: 0, guess_id: ANSWER_ID, guild_id: "111", channel_id: "222" });
        assert.equal(body.includes("avatar"), false);
        assert.equal(body.includes("member"), false);
        const finished = await guess(session.token, body);
        assert.equal(finished.status, 200, finished.text);
      }

      const board = await scoreboard("111", "today");
      const live = await windowBoard("111", [guild.playerId, global.playerId, plain.playerId]);
      const guildUrl = guildAvatarUrl("111", GUILD_ONLY, GUILD_HASH);
      const globalUrl = globalAvatarUrl(GLOBAL_ONLY, GLOBAL_HASH);
      assert.equal(avatarOf(board.rows, GUILD_ONLY), guildUrl);
      assert.equal(avatarOf(live.rows, GUILD_ONLY), guildUrl);
      assert.equal(avatarOf(board.rows, GLOBAL_ONLY), globalUrl);
      assert.equal(avatarOf(live.rows, GLOBAL_ONLY), globalUrl);
      assert.equal(globalUrl?.includes(".gif"), false);
      assert.equal(avatarOf(board.rows, PLAIN_ID), null);
      assert.equal(avatarOf(live.rows, PLAIN_ID), null);
      assert.deepEqual(Object.keys(board.rows[0]?.player ?? {}).sort(), ["avatar", "discord_user_id", "display_name"]);

      const httpBoard = await api("GET", "/api/scoreboard?day=today", { token: guild.token, guild: "111" });
      const httpRows = httpBoard.json?.rows as Array<{ player: { discord_user_id: string; avatar: string | null } }>;
      assert.equal(httpRows.find((row) => row.player.discord_user_id === GUILD_ONLY)?.player.avatar, guildUrl);
      assert.deepEqual(
        Object.keys(httpRows.find((row) => row.player.discord_user_id === GUILD_ONLY)?.player ?? {}).sort(),
        ["avatar", "discord_user_id", "display_name"],
      );

      const calls: string[] = [];
      setAvatarLoader(async (url) => {
        calls.push(url);
        if (url.includes(`/guilds/111/users/${GUILD_ONLY}/`)) return solidPng(...BLUE);
        if (url.includes(`/avatars/${GLOBAL_ONLY}/`)) return solidPng(...ORANGE);
        if (url.includes("/embed/avatars/4.png")) return solidPng(...PURPLE);
        return null;
      });
      const recap = await renderChannelCard({ puzzleNumber: board.puzzle_number, players: panelsFromRows(board.rows) });
      const posted = await renderChannelCard({ puzzleNumber: live.puzzle_number, players: panelsFromRows(live.rows) });
      assert.equal(recap.png[0], 0x89);
      assert.equal(posted.png[0], 0x89);
      const recapPng = decode(recap.png);
      const livePng = decode(posted.png);
      for (const [id, color] of [
        [GUILD_ONLY, BLUE],
        [GLOBAL_ONLY, ORANGE],
        [PLAIN_ID, PURPLE],
      ] as const) {
        const recapPanel = recap.layout.panels[board.rows.findIndex((row) => row.player.discord_user_id === id)];
        const livePanel = posted.layout.panels[live.rows.findIndex((row) => row.player.discord_user_id === id)];
        assert.ok(recapPanel && livePanel);
        assert.ok(near(pixel(recapPng, recapPanel.avatar.cx, recapPanel.avatar.cy), color), id);
        assert.ok(near(pixel(livePng, livePanel.avatar.cx, livePanel.avatar.cy), color), id);
      }
      assert.equal(calls.some((url) => url.includes(`${GLOBAL_HASH}.png`)), true);
      assert.equal(calls.some((url) => url.includes(".gif")), false);
      assert.equal(calls.some((url) => url.includes("/embed/avatars/4.png")), true);

      const saved = await sql().all<{ discord_user_id: string; avatar: string | null }>(
        `SELECT p.discord_user_id, b.avatar
         FROM live_board_players b JOIN players p ON p.id = b.player_id
         WHERE b.guild_id = '111' AND b.channel_id = '222'`,
      );
      const savedRow = (id: string) => saved.find((row) => row.discord_user_id === id);
      assert.equal(savedRow(GUILD_ONLY)?.avatar, guildUrl);
      assert.equal(savedRow(GLOBAL_ONLY)?.avatar, globalUrl);
      assert.ok(savedRow(PLAIN_ID));
      assert.equal(savedRow(PLAIN_ID)?.avatar, null);

      refresh = true;
      const day = await api("GET", "/api/day", { token: guild.token, guild: "111" });
      assert.equal(day.status, 200, day.text);
      const updated = await sql().one<{ guild_avatar: string | null; avatar: string | null }>(
        `SELECT m.guild_avatar, p.avatar
         FROM memberships m JOIN players p ON p.id = m.player_id
         WHERE p.discord_user_id = $1 AND m.guild_id = '111'`,
        [GUILD_ONLY],
      );
      assert.equal(updated?.guild_avatar, "ff00aa11");
      assert.equal(updated?.avatar, globalAvatarUrl(GUILD_ONLY, "bbbbcc"));
      const again = await scoreboard("111", "today");
      assert.equal(avatarOf(again.rows, GUILD_ONLY), guildAvatarUrl("111", GUILD_ONLY, "ff00aa11"));
    } finally {
      await mock.close();
    }
  });

  it("still posts when an avatar fetch throws and the next image in the chain is used", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url, keys.publicKey);
    const calls: string[] = [];
    setAvatarLoader(async (url) => {
      calls.push(url);
      if (url.includes("/guilds/")) throw new Error("avatar fetch failed");
      if (url.includes(`/avatars/${FALLBACK_ID}/`)) return solidPng(...GREEN);
      if (url.includes("/embed/avatars/")) return solidPng(...PURPLE);
      return null;
    });
    try {
      const signed = await signIn(FALLBACK_ID, "Ren South");
      await ensureMembership("111", signed.player.id, { guildAvatar: FALLBACK_GUILD });
      await upsertPlayer(FALLBACK_ID, "Ren South", globalAvatarUrl(FALLBACK_ID, FALLBACK_GLOBAL));
      await refreshLiveEmbed("111", "222", { playerId: signed.player.id });
      const sent = posts(mock.hits, "222");
      assert.equal(sent.length, 1);
      const pngBytes = pngOf(sent[0]?.body ?? Buffer.alloc(0));
      assert.equal(pngBytes[0], 0x89);
      const direct = await renderChannelCard({
        puzzleNumber: null,
        players: panelsFromRows((await windowBoard("111", [signed.player.id])).rows),
      });
      const png = decode(pngBytes);
      const avatar = direct.layout.panels[0]?.avatar;
      assert.ok(avatar);
      assert.ok(near(pixel(png, avatar.cx, avatar.cy), GREEN));
      const guildAt = calls.findIndex((url) => url.includes(`/guilds/111/users/${FALLBACK_ID}/`));
      const globalAt = calls.findIndex((url) => url.includes(`/avatars/${FALLBACK_ID}/${FALLBACK_GLOBAL}.png`));
      assert.ok(guildAt >= 0 && globalAt > guildAt);
      const stored = await sql().one<{ avatar: string | null }>(
        `SELECT b.avatar FROM live_board_players b JOIN players p ON p.id = b.player_id
         WHERE b.guild_id = '111' AND p.discord_user_id = $1`,
        [FALLBACK_ID],
      );
      assert.equal(stored?.avatar, guildAvatarUrl("111", FALLBACK_ID, FALLBACK_GUILD));
    } finally {
      await mock.close();
    }
  });
});

function player(discordUserId: string, avatarUrl: string | null, avatarChain: string[]): ChannelPlayer {
  return {
    discordUserId,
    avatarUrl,
    avatarChain,
    boxes: ["green", "yellow", "gray", "gray", "gray"],
    inProgress: [false, false, true, false, false],
    streak: 2,
  };
}

function avatarOf(rows: ReadonlyArray<{ player: { discord_user_id: string; avatar: string | null } }>, id: string): string | null {
  return rows.find((row) => row.player.discord_user_id === id)?.player.avatar ?? null;
}

function launch(id: string, username: string, globalName: string, userAvatar: string | null, guildAvatar: string | null) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: "111",
    channel_id: "222",
    channel: { id: "222", type: 0 },
    member: {
      nick: globalName,
      avatar: guildAvatar,
      user: { id, username, global_name: globalName, avatar: userAvatar },
    },
    data: { name: "launch", type: 4 },
  };
}

async function sessionFor(discordUserId: string, name: string): Promise<{ token: string; playerId: string }> {
  const session = newSession({
    discordUserId,
    name,
    avatar: null,
    accessToken: `token-${discordUserId}`,
    expiresInSeconds: 3600,
  });
  const claims = readToken(session.token, "session");
  if (!claims) throw new Error("session was not readable");
  const player = await sql().one<{ id: string }>(`SELECT id FROM players WHERE discord_user_id = $1`, [discordUserId]);
  if (!player) throw new Error("missing player");
  await sql().all(
    `INSERT INTO session_guilds (session_id, guild_id, player_id) VALUES ($1, '111', $2) ON CONFLICT DO NOTHING`,
    [claims.sid, player.id],
  );
  return { token: session.token, playerId: player.id };
}

async function interact(secretKey: Uint8Array, body: unknown): Promise<void> {
  const raw = JSON.stringify(body);
  const signed = signDiscordBody(raw, secretKey);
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

async function guess(token: string, body: string): Promise<{ status: number; text: string }> {
  const response = await handleRequest(
    new Request("http://bibdle.test/api/game/classic/guess", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
    }),
  );
  const text = await response.text();
  return { status: response.status, text };
}

type Hit = { method: string; path: string; body: Buffer; authorization: string };
type Reply = { status: number; json: unknown };

function startMock(
  handle?: (hit: Hit) => Reply | undefined,
): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const hit: Hit = {
      method: req.method ?? "GET",
      path: url.pathname,
      body: await readBody(req),
      authorization: req.headers.authorization ?? "",
    };
    hits.push(hit);
    const handled = handle?.(hit);
    if (handled) return send(res, handled);
    if (hit.method === "POST" && /\/channels\/[^/]+\/messages$/.test(hit.path)) {
      seq += 1;
      return send(res, { status: 200, json: { id: `msg-${seq}` } });
    }
    if (hit.method === "PATCH" && /\/channels\/[^/]+\/messages\/[^/]+$/.test(hit.path)) {
      return send(res, { status: 200, json: { id: hit.path.split("/").pop() } });
    }
    return send(res, { status: 200, json: { id: "ok" } });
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

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function posts(hits: Hit[], channelId: string): Hit[] {
  return hits.filter((hit) => hit.method === "POST" && hit.path === `/api/v10/channels/${channelId}/messages`);
}

function pngOf(body: Buffer): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const start = body.indexOf(signature);
  if (start < 0) throw new Error("png missing");
  let offset = start + 8;
  while (offset + 12 <= body.length) {
    const length = body.readUInt32BE(offset);
    const type = body.subarray(offset + 4, offset + 8).toString("ascii");
    offset += 12 + length;
    if (type === "IEND") return body.subarray(start, offset);
  }
  throw new Error("png truncated");
}

function useBot(mockUrl: string, publicKey: Uint8Array): void {
  rememberEnv("DISCORD_API_BASE", mockUrl);
  rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
  rememberEnv("DISCORD_PUBLIC_KEY", Buffer.from(publicKey).toString("hex"));
  setLiveEmbedDebounce(0);
}

const savedEnv = new Map<string, string | undefined>();

function rememberEnv(name: string, value: string | undefined): void {
  if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function restoreEnv(): void {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnv.clear();
}

function solidPng(red: number, green: number, blue: number): Uint8Array {
  const image = new PNG({ width: 8, height: 8 });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = red;
    image.data[index + 1] = green;
    image.data[index + 2] = blue;
    image.data[index + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(image));
}

function decode(bytes: Uint8Array): PNG {
  return PNG.sync.read(Buffer.from(bytes));
}

function pixel(png: PNG, x: number, y: number): number[] {
  const sx = Math.min(png.width - 1, Math.max(0, Math.round(x * CHANNEL_IMAGE_SCALE)));
  const sy = Math.min(png.height - 1, Math.max(0, Math.round(y * CHANNEL_IMAGE_SCALE)));
  const index = (png.width * sy + sx) * 4;
  return [png.data[index] ?? 0, png.data[index + 1] ?? 0, png.data[index + 2] ?? 0];
}

function near(actual: number[], expected: readonly number[] | string, tolerance = 18): boolean {
  const rgb = typeof expected === "string"
    ? [Number.parseInt(expected.slice(1, 3), 16), Number.parseInt(expected.slice(3, 5), 16), Number.parseInt(expected.slice(5, 7), 16)]
    : expected;
  return Math.abs(actual[0] - rgb[0]) <= tolerance && Math.abs(actual[1] - rgb[1]) <= tolerance && Math.abs(actual[2] - rgb[2]) <= tolerance;
}
