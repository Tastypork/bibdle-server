import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import { noteLaunch } from "../src/auth/players.ts";
import { handleRequest } from "../src/api/router.ts";
import { sql } from "../src/db.ts";
import { DiscordApi, resetDiscordRateLimits } from "../src/discord/api.ts";
import { renderChannelCard, setChannelImageRenderer } from "../src/discord/channel-image.ts";
import { publishLiveEmbed, refreshLiveEmbed, resetLiveEmbedQueue, setLiveEmbedDebounce } from "../src/discord/live.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { runScheduledCloseOut } from "../src/game/closeout.ts";
import { addDays, laDateString, laHour, laMidnightUtc } from "../src/time.ts";
import { ANSWER_ID, ANSWER_NAME, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

type Hit = { method: string; path: string; body: string; at: number };
type Reply = { status: number; json: unknown; headers?: Record<string, string> };

const savedEnv = new Map<string, string | undefined>();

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

function startMock(handle?: (hit: Hit, index: number) => Reply | Promise<Reply>): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const hit: Hit = {
      method: req.method ?? "GET",
      path: url.pathname,
      body: Buffer.concat(chunks).toString("utf8"),
      at: Date.now(),
    };
    hits.push(hit);
    const reply = handle
      ? await handle(hit, hits.length)
      : defaultReply(hit, () => {
          seq += 1;
          return `msg-${seq}`;
        });
    send(res, reply);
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

function defaultReply(hit: Hit, nextId: () => string): Reply {
  if (hit.method === "POST" && /\/channels\/[^/]+\/messages$/.test(hit.path)) return { status: 200, json: { id: nextId() } };
  if (hit.method === "PATCH" && /\/channels\/[^/]+\/messages\/[^/]+$/.test(hit.path)) {
    return { status: 200, json: { id: hit.path.split("/").pop() } };
  }
  return { status: 200, json: { id: "follow-up" } };
}

function send(res: ServerResponse, reply: Reply): void {
  const payload = JSON.stringify(reply.json);
  res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
  res.end(payload);
}

function channelPosts(hits: Hit[], channelId?: string): Hit[] {
  return hits.filter((hit) => {
    if (hit.method !== "POST" || !/\/channels\/[^/]+\/messages$/.test(hit.path)) return false;
    if (!channelId) return true;
    return hit.path === `/api/v10/channels/${channelId}/messages` || hit.path === `/channels/${channelId}/messages`;
  });
}

function channelEdits(hits: Hit[], channelId?: string): Hit[] {
  return hits.filter((hit) => {
    if (hit.method !== "PATCH" || !/\/channels\/[^/]+\/messages\/[^/]+$/.test(hit.path)) return false;
    if (!channelId) return true;
    return hit.path.includes(`/channels/${channelId}/messages/`);
  });
}

function webhookPosts(hits: Hit[]): Hit[] {
  return hits.filter((hit) => hit.method === "POST" && hit.path.includes("/webhooks/"));
}

function messagePayload(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as Record<string, unknown>;
  const marker = 'name="payload_json"';
  const at = raw.indexOf(marker);
  if (at < 0) throw new Error("payload_json missing");
  const start = raw.indexOf("{", at);
  const crlf = raw.indexOf("\r\n--", start);
  const lf = raw.indexOf("\n--", start);
  const ends = [crlf, lf].filter((index) => index >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : raw.length;
  return JSON.parse(raw.slice(start, end).trim()) as Record<string, unknown>;
}

function buttonOf(payload: Record<string, unknown>): { label?: string; custom_id?: string } {
  const rows = payload.components as Array<{ components?: Array<{ label?: string; custom_id?: string }> }> | undefined;
  return rows?.[0]?.components?.[0] ?? {};
}

const keys = nacl.sign.keyPair();

function useBot(mockUrl: string, token = "test-bot-token"): void {
  rememberEnv("DISCORD_API_BASE", mockUrl);
  rememberEnv("DISCORD_BOT_TOKEN", token);
  rememberEnv("DISCORD_PUBLIC_KEY", Buffer.from(keys.publicKey).toString("hex"));
}

async function interact(body: unknown): Promise<Response> {
  const raw = JSON.stringify(body);
  const signed = signDiscordBody(raw, keys.secretKey);
  const pending: Promise<unknown>[] = [];
  const response = await handleRequest(
    new Request("http://bibdle.test/api/interactions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature-ed25519": signed.signature,
        "x-signature-timestamp": signed.timestamp,
      },
      body: raw,
    }),
    {
      waitUntil(promise) {
        pending.push(promise);
      },
    },
  );
  await Promise.all(pending);
  return response;
}

function launch(channelId: string, channelType: number, guildId: string | undefined, token = "interaction-token") {
  return {
    type: 2,
    token,
    ...(guildId ? { guild_id: guildId } : {}),
    channel_id: channelId,
    channel: { id: channelId, type: channelType },
    member: guildId ? { user: { id: "user-1", username: "ada", global_name: "Ada Player", avatar: null } } : undefined,
    user: guildId ? undefined : { id: "user-1", username: "ada", global_name: "Ada Player", avatar: null },
    data: { name: "start", type: 1 },
  };
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("bot channel posts", () => {
  it("posts on the first launch, edits later launches, and refreshes on first start and finish", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    const { token } = await signIn();
    try {
      const first = await interact(launch("222", 0, "111"));
      assert.deepEqual(await first.json(), { type: 12 });
      assert.equal(channelPosts(mock.hits, "222").length, 1);
      const posted = messagePayload(channelPosts(mock.hits, "222")[0]?.body ?? "");
      assert.equal(buttonOf(posted).custom_id, "bibdle_play");
      assert.equal(buttonOf(posted).label, "Play now!");
      assert.match(channelPosts(mock.hits, "222")[0]?.body ?? "", /payload_json/);
      assert.match(channelPosts(mock.hits, "222")[0]?.body ?? "", /bibdle\.png/);
      assert.equal(channelPosts(mock.hits, "222")[0]?.body.includes(ANSWER_NAME), false);

      const second = await interact(launch("222", 0, "111", "interaction-token-2"));
      assert.deepEqual(await second.json(), { type: 12 });
      assert.equal(channelPosts(mock.hits, "222").length, 1);
      assert.equal(channelEdits(mock.hits, "222").length, 1);

      const guesses = [
        [0, "nilo-1"],
        [1, "pim-1"],
        [2, ANSWER_ID],
      ] as const;
      for (const [index, guessId] of guesses) {
        const guess = await api("POST", "/api/game/classic/guess", { token, guild: "111", body: { index, guess_id: guessId } });
        assert.equal(guess.status, 200, guess.text);
      }
      assert.equal(channelEdits(mock.hits, "222").length, 4);
      assert.equal(mock.hits.some((hit) => hit.path.includes("/channels/") && hit.body.includes(ANSWER_NAME)), false);
      const row = await sql().one<{ message_id: string }>(
        `SELECT message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.equal(row?.message_id, "msg-1");
    } finally {
      await mock.close();
    }
  });

  it("keeps a thread embed separate from the parent channel", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      assert.deepEqual(await (await interact(launch("222", 0, "111"))).json(), { type: 12 });
      assert.deepEqual(await (await interact(launch("thread-333", 11, "111", "thread-token"))).json(), { type: 12 });
      assert.equal(channelPosts(mock.hits, "222").length, 1);
      assert.equal(channelPosts(mock.hits, "thread-333").length, 1);
      assert.equal(channelEdits(mock.hits, "222").length, 0);
      const again = await interact(launch("thread-333", 11, "111", "thread-token-2"));
      assert.deepEqual(await again.json(), { type: 12 });
      assert.equal(channelPosts(mock.hits, "thread-333").length, 1);
      assert.equal(channelEdits(mock.hits, "thread-333").length, 1);
      assert.equal(channelEdits(mock.hits, "222").length, 0);
      const rows = await sql().all<{ channel_id: string; message_id: string }>(
        `SELECT channel_id, message_id FROM live_embeds WHERE guild_id = '111' ORDER BY channel_id`,
      );
      assert.deepEqual(
        rows.map((row) => row.channel_id),
        ["222", "thread-333"],
      );
      assert.equal(rows[1]?.message_id, channelEdits(mock.hits, "thread-333")[0]?.path.split("/").pop());
    } finally {
      await mock.close();
    }
  });

  it("reposts when Discord says the stored message is gone", async () => {
    await loadCorpus();
    let posts = 0;
    const sequenced = await startMock((hit) => {
      if (hit.method === "PATCH") return { status: 404, json: { code: 10008, message: "Unknown Message" } };
      if (hit.method === "POST" && hit.path.includes("/channels/")) {
        posts += 1;
        return { status: 200, json: { id: posts === 1 ? "msg-old" : "msg-new" } };
      }
      return { status: 200, json: { id: "follow-up" } };
    });
    useBot(sequenced.url);
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      await refreshLiveEmbed("111", "222", { now });
      await refreshLiveEmbed("111", "222", { now });
      assert.equal(channelEdits(sequenced.hits, "222").length, 1);
      assert.equal(channelPosts(sequenced.hits, "222").length, 2);
      const row = await sql().one<{ message_id: string }>(
        `SELECT message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.equal(row?.message_id, "msg-new");
    } finally {
      await sequenced.close();
    }
  });

  it("starts a new embed after midnight and leaves yesterday's message alone", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      await noteLaunch("111", "222");
      const today = laDateString(new Date());
      const yesterdayNoon = new Date(laMidnightUtc(today).getTime() + 60_000);
      const tomorrow = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      assert.equal(laDateString(yesterdayNoon), today);
      assert.equal(laHour(tomorrow), 0);
      assert.notEqual(laDateString(tomorrow), today);
      await refreshLiveEmbed("111", "222", { now: yesterdayNoon });
      const yesterdayId = channelPosts(mock.hits, "222")[0]?.body ? "msg-1" : "";
      await refreshLiveEmbed("111", "222", { now: tomorrow });
      assert.equal(channelEdits(mock.hits).some((hit) => hit.path.endsWith(`/${yesterdayId}`)), false);
      assert.equal(channelPosts(mock.hits, "222").length, 2);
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

  it("debounces a burst into one edit and coalesces calls that arrive while one is in flight", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    setLiveEmbedDebounce(40);
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      await Promise.all([
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
      ]);
      assert.equal(channelPosts(mock.hits, "222").length, 1);
      assert.equal(channelEdits(mock.hits, "222").length, 0);

      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = 0;
      const slow = await startMock(async (hit) => {
        if (hit.method === "PATCH") {
          held += 1;
          if (held === 1) await gate;
          return { status: 200, json: { id: "msg-1" } };
        }
        return { status: 200, json: { id: "msg-x" } };
      });
      rememberEnv("DISCORD_API_BASE", slow.url);
      setLiveEmbedDebounce(0);
      const first = refreshLiveEmbed("111", "222", { now });
      await waitFor(() => held === 1);
      const rest = Promise.all([
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
        refreshLiveEmbed("111", "222", { now }),
      ]);
      release();
      await first;
      await rest;
      assert.ok(channelEdits(slow.hits, "222").length <= 2);
      assert.ok(channelEdits(slow.hits, "222").length >= 1);
      await slow.close();
    } finally {
      await mock.close();
    }
  });

  it("lets one instance publish at a time, so overlapping publishes post once and pick up the later change", async () => {
    await loadCorpus();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    const slow = await startMock(async (hit) => {
      if (hit.method === "POST" && /\/channels\/[^/]+\/messages$/.test(hit.path)) {
        posts += 1;
        if (posts === 1) await gate;
        return { status: 200, json: { id: `msg-${posts}` } };
      }
      return { status: 200, json: { id: hit.path.split("/").pop() } };
    });
    useBot(slow.url);
    const { token } = await signIn();
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      // publishLiveEmbed skips the per-instance queue, so each call stands in for a separate function instance.
      const first = publishLiveEmbed("111", "222", now);
      await waitFor(() => posts === 1);
      const solved = await api("POST", "/api/game/classic/guess", { token, guild: "111", body: { index: 0, guess_id: ANSWER_ID } });
      assert.equal(solved.status, 200, solved.text);
      await publishLiveEmbed("111", "222", now);
      await publishLiveEmbed("111", "222", now);
      assert.equal(channelPosts(slow.hits, "222").length, 1);
      const waiting = await sql().one<{ dirty: boolean; held: boolean; message_id: string | null }>(
        `SELECT dirty, lease_until > now() AS held, message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.deepEqual(waiting, { dirty: true, held: true, message_id: null });
      release();
      await first;
      assert.equal(channelPosts(slow.hits, "222").length, 1);
      assert.equal(channelEdits(slow.hits, "222").length, 1);
      assert.equal(messagePayload(channelPosts(slow.hits, "222")[0]?.body ?? "").content, "No finished games yet.");
      const edit = channelEdits(slow.hits, "222")[0];
      assert.equal(edit?.path.endsWith("/msg-1"), true);
      assert.equal(messagePayload(edit?.body ?? "").content, "Ada Player is playing");
      const settled = await sql().one<{ dirty: boolean; lease_until: Date | null; message_id: string | null }>(
        `SELECT dirty, lease_until, message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.deepEqual(settled, { dirty: false, lease_until: null, message_id: "msg-1" });
    } finally {
      release();
      await slow.close();
    }
  });

  it("takes over a lease that ran out, and sends nothing once its own lease is taken", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      await sql().all(
        `INSERT INTO live_embeds (guild_id, channel_id, day, lease_until, dirty)
         VALUES ('111', '222', $1, now() - interval '1 second', true)`,
        [laDateString(now)],
      );
      await publishLiveEmbed("111", "222", now);
      assert.equal(channelPosts(mock.hits, "222").length, 1);
      assert.equal(channelEdits(mock.hits, "222").length, 0);
      const taken = await sql().one<{ dirty: boolean; lease_until: Date | null; message_id: string | null }>(
        `SELECT dirty, lease_until, message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.deepEqual(taken, { dirty: false, lease_until: null, message_id: "msg-1" });

      // Another instance takes the lease while this one is still rendering.
      setChannelImageRenderer(async (card) => {
        await sql().all(
          `UPDATE live_embeds SET lease_until = clock_timestamp() + interval '30 seconds'
           WHERE guild_id = '111' AND channel_id = '222'`,
        );
        return (await renderChannelCard(card)).png;
      });
      const before = mock.hits.length;
      await publishLiveEmbed("111", "222", now);
      assert.equal(mock.hits.length, before);
      const other = await sql().one<{ held: boolean; message_id: string | null }>(
        `SELECT lease_until > now() AS held, message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.deepEqual(other, { held: true, message_id: "msg-1" });
    } finally {
      await mock.close();
    }
  });

  it("answers bibdle_play with type 12", async () => {
    const mock = await startMock();
    useBot(mock.url);
    try {
      const response = await interact({
        type: 3,
        token: "button-token",
        guild_id: "111",
        channel_id: "222",
        data: { custom_id: "bibdle_play", component_type: 2 },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { type: 12 });
      assert.equal(mock.hits.length, 0);
      const other = await interact({
        type: 3,
        token: "button-token",
        guild_id: "111",
        channel_id: "222",
        data: { custom_id: "bibdle_other", component_type: 2 },
      });
      const body = (await other.json()) as { type: number };
      assert.notEqual(body.type, 12);
    } finally {
      await mock.close();
    }
  });

  it("does not post for a DM or group DM and returns share client", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    const { token } = await signIn();
    try {
      const dm = await interact(launch("dm-1", 1, undefined, "dm-token"));
      assert.deepEqual(await dm.json(), { type: 12 });
      const group = await interact({
        ...launch("group-1", 3, undefined, "group-token"),
        user: { id: "user-1", username: "ada", global_name: "Ada Player", avatar: null },
      });
      assert.deepEqual(await group.json(), { type: 12 });
      assert.equal(channelPosts(mock.hits).length, 0);
      assert.equal(webhookPosts(mock.hits).length, 0);
      assert.equal(mock.hits.some((hit) => hit.body.includes("bibdle.png")), false);
      for (const channelType of ["1", "3"]) {
        const before = mock.hits.length;
        const form = new FormData();
        form.set("channel_id", "dm-1");
        form.set("channel_type", channelType);
        form.set("game", "classic");
        form.set("image", new Blob([PNG], { type: "image/png" }), "card.png");
        const shared = await handleRequest(
          new Request("http://bibdle.test/api/share", {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: form,
          }),
        );
        assert.equal(shared.status, 200);
        assert.deepEqual(await shared.json(), { share: "client" });
        assert.equal(mock.hits.length, before);
      }
    } finally {
      await mock.close();
    }
  });

  it("falls back once on 50001 and 50013 and does not retry the channel", async () => {
    await loadCorpus();
    for (const code of [50001, 50013]) {
      const mock = await startMock((hit) => {
        if (hit.path.includes("/channels/") && hit.method === "POST") {
          return { status: 403, json: { code, message: code === 50001 ? "Missing Access" : "Missing Permissions" } };
        }
        return { status: 200, json: { id: "follow-up" } };
      });
      useBot(mock.url);
      try {
        const response = await interact(launch(`ch-${code}`, 0, "111", `token-${code}`));
        assert.deepEqual(await response.json(), { type: 12 });
        assert.equal(channelPosts(mock.hits).length, 1);
        assert.equal(webhookPosts(mock.hits).length, 1);
        assert.equal(channelEdits(mock.hits).length, 0);
        const stored = await sql().one<{ message_id: string }>(
          `SELECT message_id FROM live_embeds WHERE channel_id = $1`,
          [`ch-${code}`],
        );
        assert.equal(stored?.message_id, "follow-up");
      } finally {
        await mock.close();
      }
    }
  });

  it("waits for retry_after before a second attempt", async () => {
    const mock = await startMock((hit, index) => {
      if (index === 1 && hit.method === "POST") {
        return { status: 429, json: { retry_after: 0.15, message: "You are being rate limited." }, headers: { "retry-after": "0.15" } };
      }
      return { status: 200, json: { id: "msg-after-limit" } };
    });
    useBot(mock.url);
    resetDiscordRateLimits();
    try {
      const discord = new DiscordApi();
      const result = await discord.createMessage("222", { content: "hello" });
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.id, "msg-after-limit");
      assert.equal(channelPosts(mock.hits, "222").length, 2);
      const gap = (mock.hits[1]?.at ?? 0) - (mock.hits[0]?.at ?? 0);
      assert.ok(gap >= 140, `gap ${gap}`);
    } finally {
      await mock.close();
    }
  });

  it("posts one recap to the latest launch thread, skips a guild where nobody played, and does not post twice", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    const { token } = await signIn();
    try {
      const wrong = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        channel: "222",
        body: { index: 0, guess_id: ANSWER_ID },
      });
      assert.equal(wrong.status, 200, wrong.text);
      await noteLaunch("111", "thread-333");
      await noteLaunch("999", "quiet");
      const today = laDateString(new Date());
      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      assert.equal(laHour(midnight), 0);
      const setup = mock.hits.length;
      const first = await runScheduledCloseOut(midnight);
      assert.equal(first.acted, true);
      const recapHits = mock.hits.slice(setup);
      assert.equal(channelPosts(recapHits, "thread-333").length, 1);
      assert.equal(channelPosts(recapHits, "quiet").length, 0);
      assert.equal(channelPosts(recapHits, "222").length, 0);
      const recap = messagePayload(channelPosts(recapHits, "thread-333")[0]?.body ?? "");
      assert.equal(buttonOf(recap).custom_id, "bibdle_play");
      assert.equal(buttonOf(recap).label, "Play now!");
      assert.match(channelPosts(recapHits, "thread-333")[0]?.body ?? "", /bibdle\.png/);
      const recapText = String(recap.content ?? "");
      assert.equal(recapText.includes(ANSWER_NAME), true);
      assert.equal(/\bpoints\b/i.test(recapText), false);
      const posted = await sql().one<{ channel_id: string; status: string }>(
        `SELECT channel_id, status FROM summary_posts WHERE guild_id = '111'`,
      );
      assert.equal(posted?.status, "posted");
      assert.equal(posted?.channel_id, "thread-333");
      const skipped = await sql().one<{ status: string; message_id: string | null }>(
        `SELECT status, message_id FROM summary_posts WHERE guild_id = '999'`,
      );
      assert.equal(skipped?.status, "skipped");
      assert.equal(skipped?.message_id, null);
      const before = mock.hits.length;
      const second = await runScheduledCloseOut(midnight);
      assert.equal(second.acted, true);
      assert.equal(mock.hits.length, before);
      assert.equal(channelPosts(mock.hits, "thread-333").length, 1);
    } finally {
      await mock.close();
    }
  });

  it("tries the previous launch channel once when the latest thread rejects the bot", async () => {
    await loadCorpus();
    const mock = await startMock((hit) => {
      if (hit.path.includes("/channels/thread-333/")) {
        return { status: 403, json: { code: 50013, message: "Missing Permissions" } };
      }
      if (hit.method === "POST" && hit.path.includes("/channels/")) return { status: 200, json: { id: "msg-prev" } };
      return { status: 200, json: { id: "other" } };
    });
    useBot(mock.url);
    const { token } = await signIn();
    try {
      const solved = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        channel: "222",
        body: { index: 0, guess_id: ANSWER_ID },
      });
      assert.equal(solved.status, 200, solved.text);
      await noteLaunch("111", "thread-333");
      const today = laDateString(new Date());
      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      const setup = mock.hits.length;
      await runScheduledCloseOut(midnight);
      const recapHits = mock.hits.slice(setup);
      assert.equal(channelPosts(recapHits, "thread-333").length, 1);
      assert.equal(channelPosts(recapHits, "222").length, 1);
      const row = await sql().one<{ channel_id: string; status: string }>(
        `SELECT channel_id, status FROM summary_posts WHERE guild_id = '111'`,
      );
      assert.equal(row?.status, "posted");
      assert.equal(row?.channel_id, "222");
    } finally {
      await mock.close();
    }
  });

  it("credits the player on share and leaves the answer out", async () => {
    await loadCorpus();
    const mock = await startMock();
    useBot(mock.url);
    const { token } = await signIn();
    try {
      const solved = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        channel: "thread-333",
        body: { index: 0, guess_id: ANSWER_ID },
      });
      assert.equal(solved.status, 200, solved.text);
      const before = channelPosts(mock.hits, "thread-333").length;
      const form = new FormData();
      form.set("guild_id", "111");
      form.set("channel_id", "thread-333");
      form.set("channel_type", "11");
      form.set("game", "classic");
      form.set("image", new Blob([PNG], { type: "image/png" }), "card.png");
      const shared = await handleRequest(
        new Request("http://bibdle.test/api/share", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form,
        }),
      );
      assert.equal(shared.status, 200, await shared.clone().text());
      const payload = (await shared.json()) as { share: string; message_id?: string };
      assert.equal(payload.share, "bot");
      assert.equal(typeof payload.message_id, "string");
      const card = channelPosts(mock.hits, "thread-333").at(-1);
      assert.ok(card);
      assert.equal(channelPosts(mock.hits, "thread-333").length, before + 1);
      assert.match(card?.body ?? "", /Shared by Ada Player/);
      assert.match(card?.body ?? "", /<@user-1>/);
      assert.equal(card?.body.includes(ANSWER_NAME), false);
      assert.equal(/\bpoints\b/i.test(card?.body ?? ""), false);
    } finally {
      await mock.close();
    }
  });

  it("keeps canary tokens out of logs and health", async () => {
    await loadCorpus();
    const bot = "canary-bot-token-9f3a2c";
    const interaction = "canary-interaction-token-9f3a2c";
    const mock = await startMock((hit) => {
      if (hit.path.includes("/channels/")) return { status: 403, json: { code: 50013, message: "Missing Permissions" } };
      return { status: 200, json: { id: "follow-up" } };
    });
    useBot(mock.url, bot);
    const lines: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => {
      lines.push(args.map((part) => String(part)).join(" "));
    };
    console.error = (...args: unknown[]) => {
      lines.push(args.map((part) => String(part)).join(" "));
    };
    try {
      const response = await interact(launch("222", 0, "111", interaction));
      assert.deepEqual(await response.json(), { type: 12 });
      const health = await api("GET", "/api/health");
      assert.equal(health.status, 200);
      const posts = health.json?.channel_posts as {
        live_embeds_today: number;
        live_ok: number;
        live_failed: number;
        last_live: { op: string; http_status: number; code: number | null; message: string | null; at: string } | null;
        recap_posted: number;
        recap_skipped: number;
      };
      assert.equal(typeof posts.live_embeds_today, "number");
      assert.equal(typeof posts.live_ok, "number");
      assert.equal(typeof posts.live_failed, "number");
      assert.equal(typeof posts.recap_posted, "number");
      assert.equal(typeof posts.recap_skipped, "number");
      assert.ok(posts.live_failed >= 1);
      assert.equal(posts.last_live?.op, "fallback");
      assert.equal(posts.last_live?.http_status, 200);
      const logged = lines.join("\n");
      for (const canary of [bot, interaction, bot.slice(0, 18)]) {
        assert.equal(logged.includes(canary), false, canary);
        assert.equal(health.text.includes(canary), false, canary);
      }
      assert.match(logged, /discord live-post 403 50013 no-message Missing Permissions/);
      assert.equal(health.text.includes("thread"), false);
      assert.equal(health.text.includes("msg-"), false);
    } finally {
      console.log = originalLog;
      console.error = originalError;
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
        reject(new Error("timed out waiting for the in-flight edit"));
      }
    }, 5);
  });
}
