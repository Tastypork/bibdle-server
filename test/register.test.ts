import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, describe, it } from "node:test";
import { handleRequest } from "../src/api/router.ts";
import { slashCommands } from "../src/discord/commands.ts";
import { DISCORD_APPLICATION_ID } from "../src/discord/constants.ts";
import {
  ENTRY_POINT_APP_HANDLER,
  commandNames,
  ensureCommandsRegistered,
  resetCommandRegistrationMemory,
  type CommandRegistrationSource,
} from "../src/discord/register.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { api, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

const SECRET = "sentinel-client-secret-zz";
const ACCESS = "sentinel-access-token-zz";
const GUILD = "802272163536961627";
const KEYS = ["CONTEXT", "DEPLOY_ID", "DISCORD_CLIENT_SECRET", "DISCORD_TEST_GUILD_ID", "DISCORD_API_BASE", "DISCORD_PUBLIC_KEY"] as const;
const saved = new Map<string, string | undefined>();

type Call = { url: string; method: string; authorization: string | null; body: string };

function rememberEnv(): void {
  for (const key of KEYS) saved.set(key, process.env[key]);
}

function restoreEnv(): void {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
}

afterEach(() => {
  restoreEnv();
  resetCommandRegistrationMemory();
});

function bodyText(body: BodyInit | null | undefined): string {
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  return "";
}

function source(context: string | undefined, deployId = "deploy-1"): CommandRegistrationSource & { reads: () => number } {
  let reads = 0;
  return {
    context: () => context,
    deployId: () => deployId,
    clientSecret: () => {
      reads += 1;
      return SECRET;
    },
    guildId: () => GUILD,
    reads: () => reads,
  };
}

describe("production command registration", () => {
  it("skips every context except production without reading the client secret", async () => {
    for (const context of [undefined, "", "deploy-preview", "branch-deploy", "dev", "Production"]) {
      resetCommandRegistrationMemory();
      const registration = source(context);
      await ensureCommandsRegistered(registration);
      assert.equal(registration.reads(), 0, String(context));
    }
    const missingDeploy = source("production", "   ");
    await ensureCommandsRegistered(missingDeploy);
    assert.equal(missingDeploy.reads(), 0);
  });

  it("registers once per deploy and keeps the sentinel out of logs and health", async () => {
    rememberEnv();
    process.env.CONTEXT = "production";
    process.env.DEPLOY_ID = "deploy-commands";
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const calls: Call[] = [];
    const logs: string[] = [];
    const originalFetch = globalThis.fetch;
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = bodyText(init?.body);
      calls.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization"), body });
      if (url === "https://discord.com/api/oauth2/token") {
        return new Response(JSON.stringify({ access_token: ACCESS, leaked: SECRET }), { status: 200 });
      }
      if (url.endsWith(`/guilds/${GUILD}/commands`) && (init?.method ?? "GET") === "PUT") {
        return new Response(JSON.stringify({ leaked: SECRET }), { status: 200 });
      }
      if (url.endsWith(`/applications/${DISCORD_APPLICATION_ID}/commands`) && (init?.method ?? "GET") === "GET") {
        return new Response(JSON.stringify([{ id: "entry-1", type: 4, name: "Launch", leaked: SECRET }]), { status: 200 });
      }
      if (url.endsWith("/commands/entry-1") && init?.method === "PATCH") {
        return new Response(JSON.stringify({ id: "entry-1", type: 4, handler: ENTRY_POINT_APP_HANDLER, leaked: SECRET }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ leaked: SECRET }), { status: 500 });
    }) as typeof fetch;
    try {
      const health = await api("GET", "/api/health");
      assert.equal(health.status, 200);
      const commands = health.json?.commands as {
        guild_id: string;
        names: string[];
        http_status: number;
        deploy_id: string;
        at: string;
        step: string;
      };
      assert.equal(commands.guild_id, GUILD);
      assert.deepEqual(commands.names, commandNames());
      assert.equal(commands.http_status, 200);
      assert.equal(commands.deploy_id, "deploy-commands");
      assert.equal(commands.step, "commands");
      assert.equal(Number.isNaN(Date.parse(commands.at)), false);
      assert.deepEqual(Object.keys(commands).sort(), ["at", "deploy_id", "guild_id", "http_status", "names", "step"]);
      assert.equal(health.json?.entry_point_handler, 1);
      assert.equal(health.text.includes(SECRET), false);
      assert.equal(health.text.includes(ACCESS), false);
      const logged = logs.join("\n");
      assert.equal(logged.includes(SECRET), false);
      assert.equal(logged.includes(ACCESS), false);
      assert.match(logged, /command registration commands 200: start, scoreboard, leaderboard/);
      assert.match(logged, /command registration entry_point 200: launch/);
      assert.equal(calls.filter((call) => call.method === "PUT" && call.url.endsWith("/commands") && !call.url.includes("/guilds/")).length, 0);
      const tokenCall = calls.find((call) => call.url === "https://discord.com/api/oauth2/token");
      assert.equal(tokenCall?.method, "POST");
      assert.equal(tokenCall?.body, "grant_type=client_credentials&scope=applications.commands.update");
      assert.equal(tokenCall?.body.includes(SECRET), false);
      const basic = tokenCall?.authorization ?? "";
      assert.equal(basic.startsWith("Basic "), true);
      const decoded = Buffer.from(basic.slice(6), "base64").toString("utf8");
      assert.equal(decoded.startsWith(`${DISCORD_APPLICATION_ID}:`), true);
      assert.equal(decoded.slice(DISCORD_APPLICATION_ID.length + 1) === SECRET, true);
      const put = calls.find((call) => call.method === "PUT");
      assert.equal(put?.url, `https://discord.com/api/v10/applications/${DISCORD_APPLICATION_ID}/guilds/${GUILD}/commands`);
      assert.equal(put?.authorization === `Bearer ${ACCESS}`, true);
      assert.equal(put?.authorization?.includes(SECRET), false);
      assert.deepEqual(JSON.parse(put?.body ?? "null"), slashCommands);
      const patch = calls.find((call) => call.method === "PATCH");
      assert.equal(patch?.url.endsWith("/commands/entry-1"), true);
      assert.deepEqual(JSON.parse(patch?.body ?? "null"), { handler: 1 });
      const before = calls.length;
      const again = await api("GET", "/api/health");
      assert.equal(again.json?.entry_point_handler, 1);
      assert.equal(calls.length, before);
      resetCommandRegistrationMemory();
      await api("GET", "/api/health");
      assert.equal(calls.length, before);
    } finally {
      globalThis.fetch = originalFetch;
      console.log = originalLog;
    }
  });

  it("records a token 401 and a commands 403 without retrying or leaking bodies", async () => {
    rememberEnv();
    process.env.CONTEXT = "production";
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const calls: Call[] = [];
    const logs: string[] = [];
    const originalFetch = globalThis.fetch;
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    };
    let mode: "token" | "commands" = "token";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        body: bodyText(init?.body),
      });
      if (url.endsWith("/oauth2/token")) {
        if (mode === "token") return new Response(JSON.stringify({ error: SECRET, access_token: ACCESS }), { status: 401 });
        return new Response(JSON.stringify({ access_token: ACCESS }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: SECRET, access_token: ACCESS }), { status: 403 });
    }) as typeof fetch;
    try {
      process.env.DEPLOY_ID = "deploy-token-401";
      const denied = await api("GET", "/api/health");
      const tokenCommands = denied.json?.commands as { step: string; http_status: number; names: string[] };
      assert.equal(denied.status, 200);
      assert.equal(tokenCommands.step, "token");
      assert.equal(tokenCommands.http_status, 401);
      assert.deepEqual(tokenCommands.names, ["start", "scoreboard", "leaderboard"]);
      assert.equal(denied.json?.entry_point_handler, null);
      assert.equal(denied.json?.db_ok, true);
      assert.equal(calls.filter((call) => call.method === "PUT").length, 0);
      const tokenCount = calls.length;
      await api("GET", "/api/health");
      assert.equal(calls.length, tokenCount);

      mode = "commands";
      process.env.DEPLOY_ID = "deploy-commands-403";
      resetCommandRegistrationMemory();
      const forbidden = await api("GET", "/api/health");
      const putCommands = forbidden.json?.commands as { step: string; http_status: number };
      assert.equal(putCommands.step, "commands");
      assert.equal(putCommands.http_status, 403);
      assert.equal(forbidden.json?.entry_point_handler, null);
      assert.equal(calls.filter((call) => call.method === "GET" && call.url.endsWith("/commands")).length, 0);
      const logged = logs.join("\n");
      const body = `${denied.text}\n${forbidden.text}\n${logged}`;
      assert.equal(body.includes(SECRET), false);
      assert.equal(body.includes(ACCESS), false);
    } finally {
      globalThis.fetch = originalFetch;
      console.log = originalLog;
    }
  });

  it("posts one entry-point command when none exists and coalesces concurrent callers", async () => {
    rememberEnv();
    delete process.env.DISCORD_API_BASE;
    const calls: Call[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", authorization: null, body: bodyText(init?.body) });
      if (url.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: ACCESS }), { status: 200 });
      if (init?.method === "PUT") return new Response("{}", { status: 200 });
      if ((init?.method ?? "GET") === "GET") return new Response("[]", { status: 200 });
      if (init?.method === "POST") return new Response(JSON.stringify({ handler: 1 }), { status: 201 });
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    try {
      const registration = source("production", "deploy-post");
      await Promise.all([ensureCommandsRegistered(registration), ensureCommandsRegistered(registration)]);
      assert.equal(calls.filter((call) => call.url.endsWith("/oauth2/token")).length, 1);
      assert.equal(calls.filter((call) => call.method === "PUT").length, 1);
      assert.equal(calls.filter((call) => call.method === "POST" && call.url.endsWith("/commands")).length, 1);
      assert.equal(calls.filter((call) => call.method === "PUT" && !call.url.includes("/guilds/")).length, 0);
      const created = JSON.parse(calls.find((call) => call.method === "POST" && call.url.endsWith("/commands"))?.body ?? "null") as {
        type: number;
        handler: number;
      };
      assert.equal(created.type, 4);
      assert.equal(created.handler, ENTRY_POINT_APP_HANDLER);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("launch interactions", () => {
  it("answers type 12 for /start and the entry point", async () => {
    rememberEnv();
    const keys = nacl.sign.keyPair();
    process.env.DISCORD_PUBLIC_KEY = Buffer.from(keys.publicKey).toString("hex");
    delete process.env.CONTEXT;
    for (const data of [{ name: "start" }, { name: "launch", type: 4 }]) {
      const payload = {
        type: 2,
        token: "launch-token",
        guild_id: "111",
        channel_id: "222",
        member: { user: { id: "user-1", username: "ada", global_name: "Ada" } },
        data,
      };
      const raw = JSON.stringify(payload);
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
      assert.deepEqual(await response.json(), { type: 12 });
    }
  });
});
