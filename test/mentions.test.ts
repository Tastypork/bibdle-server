import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import { handleRequest } from "../src/api/router.ts";
import { DiscordApi, resetDiscordRateLimits, silenceMentions } from "../src/discord/api.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { ANSWER_ID, loadCorpus } from "./corpus.ts";
import { api, signIn, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

type Hit = { method: string; path: string; body: string };

const saved = new Map<string, string | undefined>();

function remember(name: string, value: string | undefined): void {
  if (!saved.has(name)) saved.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  resetDiscordRateLimits();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
});

const LOUD = {
  parse: ["users", "roles", "everyone"],
  users: ["999"],
  roles: ["123"],
  replied_user: true,
};

const NICK = "Ada <@&123> @everyone @here";

function startMock(): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    hits.push({ method: req.method ?? "GET", path: url.pathname, body: Buffer.concat(chunks).toString("utf8") });
    send(res, 200, { id: `msg-${hits.length}` });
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

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function messageBody(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as Record<string, unknown>;
  const marker = 'name="payload_json"';
  const at = raw.indexOf(marker);
  assert.ok(at >= 0, "payload_json");
  const start = raw.indexOf("{", at);
  let depth = 0;
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(raw.slice(start, index + 1)) as Record<string, unknown>;
    }
  }
  throw new Error("payload_json was not closed");
}

function assertSilent(payload: Record<string, unknown>, where: "top" | "data" = "top"): void {
  const host = where === "data" ? (payload.data as Record<string, unknown>) : payload;
  const mentions = host.allowed_mentions as Record<string, unknown>;
  assert.deepEqual(mentions, { parse: [] });
  assert.deepEqual(Object.keys(mentions).sort(), ["parse"]);
  assert.equal("users" in mentions, false);
  assert.equal("roles" in mentions, false);
  assert.equal("replied_user" in mentions, false);
}

describe("silent mentions", () => {
  it("replaces a caller allow-list on the helper", () => {
    const silenced = silenceMentions({
      content: `${NICK} <@999>`,
      allowed_mentions: LOUD,
    }) as Record<string, unknown>;
    assertSilent(silenced);
    assert.match(String(silenced.content), /<@&123>/);
    assert.match(String(silenced.content), /@everyone/);
    assert.match(String(silenced.content), /@here/);

    const callback = silenceMentions({
      type: 4,
      data: { content: NICK, allowed_mentions: LOUD },
    }) as Record<string, unknown>;
    assertSilent(callback, "data");
    assert.equal("allowed_mentions" in callback, false);
    const updated = silenceMentions({
      type: 7,
      data: { content: NICK, allowed_mentions: LOUD },
    }) as Record<string, unknown>;
    assertSilent(updated, "data");
  });

  it("forces parse [] on create, edit, follow-up, and upload", async () => {
    const mock = await startMock();
    remember("DISCORD_API_BASE", mock.url);
    remember("DISCORD_BOT_TOKEN", "test-bot-token");
    const discord = new DiscordApi();
    const noisy = {
      content: `${NICK} <@999>`,
      allowed_mentions: LOUD,
    };
    try {
      await discord.createMessage("222", noisy);
      await discord.editMessage("222", "msg-1", noisy);
      await discord.followUp("mention-interaction-token", noisy);
      await discord.createFollowUp("mention-interaction-token", noisy);
      const uploaded = await discord.uploadMessage("222", `${NICK} <@999>`, Uint8Array.from([1, 2, 3]), "bibdle.png");
      assert.equal(uploaded.ok, true);
      assert.equal(mock.hits.length, 5);
      const [created, edited, patched, posted, upload] = mock.hits;
      assert.equal(created?.method, "POST");
      assert.match(created?.path ?? "", /\/channels\/222\/messages$/);
      assert.equal(edited?.method, "PATCH");
      assert.match(edited?.path ?? "", /\/channels\/222\/messages\/msg-1$/);
      assert.equal(patched?.method, "PATCH");
      assert.match(patched?.path ?? "", /\/messages\/@original$/);
      assert.equal(posted?.method, "POST");
      assert.match(posted?.path ?? "", /\/webhooks\//);
      assert.equal(upload?.method, "POST");
      for (const hit of [created, edited, patched, posted]) {
        const payload = messageBody(hit?.body ?? "");
        assertSilent(payload);
        assert.match(String(payload.content), /<@&123>/);
        assert.match(String(payload.content), /@everyone/);
        assert.match(String(payload.content), /@here/);
      }
      const card = messageBody(upload?.body ?? "");
      assertSilent(card);
      assert.match(String(card.content), /<@&123>/);
      assert.match(String(card.content), /@everyone/);
      assert.match(String(card.content), /@here/);
      assert.equal(upload?.body.includes('"users"'), false);
      assert.equal(upload?.body.includes('"roles"'), false);
      assert.equal(upload?.body.includes("replied_user"), false);
    } finally {
      await mock.close();
    }
  });

  it("puts parse [] on a direct interaction message response", async () => {
    const keys = nacl.sign.keyPair();
    remember("DISCORD_PUBLIC_KEY", Buffer.from(keys.publicKey).toString("hex"));
    const raw = JSON.stringify({
      type: 3,
      token: "button-token",
      data: { custom_id: "bibdle_other", component_type: 2 },
    });
    const signed = signDiscordBody(raw, keys.secretKey);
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
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { type: number; data: Record<string, unknown> };
    assert.equal(body.type, 4);
    assertSilent({ data: body.data }, "data");
  });

  it("shares a nick that contains a role mention and @everyone without enabling mentions", async () => {
    await loadCorpus();
    const mock = await startMock();
    remember("DISCORD_API_BASE", mock.url);
    remember("DISCORD_BOT_TOKEN", "test-bot-token");
    const { token } = await signIn("user-1", NICK);
    try {
      const solved = await api("POST", "/api/game/classic/guess", {
        token,
        guild: "111",
        channel: "222",
        body: { index: 0, guess_id: ANSWER_ID },
      });
      assert.equal(solved.status, 200, solved.text);
      const form = new FormData();
      form.set("guild_id", "111");
      form.set("channel_id", "222");
      form.set("channel_type", "0");
      form.set("game", "classic");
      form.set("image", new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }), "card.png");
      const shared = await handleRequest(
        new Request("http://bibdle.test/api/share", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form,
        }),
      );
      assert.equal(shared.status, 200, await shared.clone().text());
      const uploads = mock.hits.filter((hit) => hit.body.includes("payload_json") && hit.body.includes("Shared by"));
      assert.equal(uploads.length, 1);
      const card = messageBody(uploads[0]?.body ?? "");
      assertSilent(card);
      assert.match(String(card.content), /Shared by Ada <@&123> @everyone @here/);
      assert.match(String(card.content), /<@user-1>/);
      for (const hit of mock.hits) {
        if (!hit.body.includes("payload_json") && !hit.body.trim().startsWith("{")) continue;
        assertSilent(messageBody(hit.body));
      }
    } finally {
      await mock.close();
    }
  });
});
