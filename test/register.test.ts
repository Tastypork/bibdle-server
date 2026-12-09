import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, describe, it } from "node:test";
import pg from "pg";
import { handleRequest } from "../src/api/router.ts";
import { globalCommandPayload } from "../src/discord/commands.ts";
import { DISCORD_APPLICATION_ID } from "../src/discord/constants.ts";
import {
  ENTRY_POINT_APP_HANDLER,
  commandNames,
  commandsSkip,
  REGISTRATION_RETRY_MS,
  ensureCommandsRegistered,
  resetCommandRegistrationMemory,
  type DeployGate,
} from "../src/discord/register.ts";
import { signDiscordBody } from "../src/discord/verify.ts";
import { api, useDatabase } from "./harness.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

useDatabase();

const SECRET = "sentinel-client-secret-zz";
const ACCESS = "sentinel-access-token-zz";
const GUILD = "802272163536961627";
const KEYS = ["DISCORD_CLIENT_SECRET", "DISCORD_TEST_GUILD_ID", "DISCORD_API_BASE", "DISCORD_PUBLIC_KEY"] as const;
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

function countingReaders(): { secret: () => string | undefined; guildId: () => string | undefined; reads: () => number } {
  let reads = 0;
  return {
    secret: () => {
      reads += 1;
      return SECRET;
    },
    guildId: () => GUILD,
    reads: () => reads,
  };
}

function production(id?: string): DeployGate {
  return { context: "production", id };
}

describe("production command registration", () => {
  it("registers only for a production deploy id and does not read the secret otherwise", async () => {
    for (const context of [undefined, "", "deploy-preview", "branch-deploy", "dev", "Production"]) {
      resetCommandRegistrationMemory();
      const readers = countingReaders();
      assert.equal(await ensureCommandsRegistered({ context, id: "deploy-1" }, { readers }), "not_production");
      assert.equal(readers.reads(), 0, String(context));
    }
    const missing = countingReaders();
    assert.equal(await ensureCommandsRegistered(production(), { readers: missing }), "no_deploy_id");
    assert.equal(await ensureCommandsRegistered(production("   "), { readers: missing }), "no_deploy_id");
    assert.equal(missing.reads(), 0);
  });

  it("registers once per deploy and keeps the sentinel out of logs and health", async () => {
    rememberEnv();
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
      if (url.endsWith(`/applications/${DISCORD_APPLICATION_ID}/commands`) && init?.method === "PUT") {
        return new Response(
          JSON.stringify([{ id: "900000000000000001", type: 4, name: "Launch", handler: ENTRY_POINT_APP_HANDLER, leaked: SECRET }]),
          { status: 200 },
        );
      }
      if (url.endsWith(`/guilds/${GUILD}/commands`) && init?.method === "PUT") {
        return new Response("[]", { status: 200 });
      }
      if (url.endsWith(`/applications/${DISCORD_APPLICATION_ID}/commands`) && (init?.method ?? "GET") === "GET") {
        return new Response(
          JSON.stringify([
            {
              id: "900000000000000001",
              type: 4,
              name: "Launch",
              description: "Launch Activity",
              handler: 2,
              dm_permission: false,
              integration_types: [0, 1],
              contexts: [0, 1, 2],
              leaked: SECRET,
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ leaked: SECRET }), { status: 500 });
    }) as typeof fetch;
    try {
      const deploy = { context: "production", id: "deploy-commands" };
      const health = await api("GET", "/api/health", { deploy });
      assert.equal(health.status, 200);
      const commands = health.json?.commands as {
        names: string[];
        http_status: number;
        deploy_id: string;
        at: string;
        step: string;
        error_detail: unknown;
      };
      assert.deepEqual(commands.names, commandNames());
      assert.equal(commands.http_status, 200);
      assert.equal(commands.deploy_id, "deploy-commands");
      assert.equal(commands.step, "commands");
      assert.equal(commands.error_detail, null);
      assert.equal(Number.isNaN(Date.parse(commands.at)), false);
      assert.deepEqual(Object.keys(commands).sort(), ["at", "deploy_id", "error_detail", "http_status", "names", "step"]);
      assert.equal(health.json?.entry_point_handler, 1);
      assert.equal(health.json?.commands_skip, null);
      assert.equal(health.text.includes(SECRET), false);
      assert.equal(health.text.includes(ACCESS), false);
      const logged = logs.join("\n");
      assert.equal(logged.includes(SECRET), false);
      assert.equal(logged.includes(ACCESS), false);
      assert.match(logged, /command registration commands 200: start, scoreboard, leaderboard/);
      assert.match(logged, /command registration entry_point 200: launch/);
      const guildPuts = calls.filter((call) => call.method === "PUT" && call.url.includes("/guilds/"));
      assert.equal(guildPuts.length, 1);
      assert.equal(guildPuts[0]?.url, `https://discord.com/api/v10/applications/${DISCORD_APPLICATION_ID}/guilds/${GUILD}/commands`);
      assert.deepEqual(JSON.parse(guildPuts[0]?.body ?? "null"), []);
      assert.match(logged, /command registration guild_cleanup 200/);
      const tokenCall = calls.find((call) => call.url === "https://discord.com/api/oauth2/token");
      assert.equal(tokenCall?.method, "POST");
      assert.equal(tokenCall?.body, "grant_type=client_credentials&scope=applications.commands.update");
      assert.equal(tokenCall?.body.includes(SECRET), false);
      const basic = tokenCall?.authorization ?? "";
      assert.equal(basic.startsWith("Basic "), true);
      const decoded = Buffer.from(basic.slice(6), "base64").toString("utf8");
      assert.equal(decoded.startsWith(`${DISCORD_APPLICATION_ID}:`), true);
      assert.equal(decoded.slice(DISCORD_APPLICATION_ID.length + 1) === SECRET, true);
      const put = calls.find((call) => call.method === "PUT" && !call.url.includes("/guilds/"));
      assert.equal(put?.url, `https://discord.com/api/v10/applications/${DISCORD_APPLICATION_ID}/commands`);
      assert.equal(put?.authorization === `Bearer ${ACCESS}`, true);
      assert.equal(put?.authorization?.includes(SECRET), false);
      const payload = JSON.parse(put?.body ?? "null") as Array<{ type?: number; handler?: number; name?: string; id?: string }>;
      assert.deepEqual(
        payload,
        globalCommandPayload({ id: "900000000000000001", name: "Launch", description: "Launch Activity" }),
      );
      assert.equal(payload.filter((command) => command.type === 4).length, 1);
      assert.equal(payload.find((command) => command.type === 4)?.handler, 1);
      assert.equal(payload.find((command) => command.type === 4)?.name, "Launch");
      assert.equal(put?.body.includes(SECRET), false);
      assert.equal(put?.body.includes("dm_permission"), false);
      assert.equal(calls.some((call) => call.method === "PATCH"), false);
      assert.equal(calls.some((call) => call.method === "POST" && call.url.endsWith("/commands")), false);
      const before = calls.length;
      const again = await api("GET", "/api/health", { deploy });
      assert.equal(again.json?.entry_point_handler, 1);
      assert.equal(calls.length, before);
      resetCommandRegistrationMemory();
      await api("GET", "/api/health", { deploy });
      assert.equal(calls.length, before);
    } finally {
      globalThis.fetch = originalFetch;
      console.log = originalLog;
    }
  });

  it("records a token 401 and a commands 403 without retrying or leaking bodies", async () => {
    rememberEnv();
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
      const denied = await api("GET", "/api/health", { deploy: production("deploy-token-401") });
      const tokenCommands = denied.json?.commands as { step: string; http_status: number; names: string[] };
      assert.equal(denied.status, 200);
      assert.equal(tokenCommands.step, "token");
      assert.equal(tokenCommands.http_status, 401);
      assert.deepEqual(tokenCommands.names, ["start", "scoreboard", "leaderboard"]);
      assert.equal(denied.json?.entry_point_handler, null);
      assert.equal(denied.json?.db_ok, true);
      assert.equal(calls.filter((call) => call.method === "PUT").length, 0);
      const tokenCount = calls.length;
      await api("GET", "/api/health", { deploy: production("deploy-token-401") });
      assert.equal(calls.length, tokenCount);

      mode = "commands";
      resetCommandRegistrationMemory();
      const forbidden = await api("GET", "/api/health", { deploy: production("deploy-commands-403") });
      const putCommands = forbidden.json?.commands as { step: string; http_status: number };
      assert.equal(putCommands.step, "commands");
      assert.equal(putCommands.http_status, 403);
      assert.equal(forbidden.json?.entry_point_handler, null);
      assert.equal(calls.filter((call) => call.method === "PATCH").length, 0);
      assert.equal(calls.filter((call) => call.method === "POST" && call.url.endsWith("/commands")).length, 0);
      const logged = logs.join("\n");
      const body = `${denied.text}\n${forbidden.text}\n${logged}`;
      assert.equal(body.includes(SECRET), false);
      assert.equal(body.includes(ACCESS), false);
    } finally {
      globalThis.fetch = originalFetch;
      console.log = originalLog;
    }
  });

  it("records a sanitized commands 400 and does not retry inside five minutes", async () => {
    rememberEnv();
    const bot = "canary-discord-bot-token-zz";
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_BOT_TOKEN = bot;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const calls: Call[] = [];
    const logs: string[] = [];
    const originalFetch = globalThis.fetch;
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    };
    const discordMessage = `You cannot remove this app's Entry Point command in a bulk update operation. ${SECRET} ${bot}`;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const method = init?.method ?? "GET";
      calls.push({ url, method, authorization: headers.get("authorization"), body: bodyText(init?.body) });
      if (url.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: ACCESS, leaked: SECRET }), { status: 200 });
      if (method === "GET") {
        return new Response(
          JSON.stringify([
            {
              id: "900000000000000001",
              type: 4,
              name: "Launch",
              description: "Launch Activity",
              handler: 2,
              dm_permission: true,
              leaked: SECRET,
              authorization: `Bearer ${ACCESS}`,
            },
          ]),
          { status: 200, headers: { authorization: `Bearer ${bot}` } },
        );
      }
      return new Response(
        JSON.stringify({
          code: 50240,
          message: discordMessage,
          errors: {
            _errors: [{ code: "ENTRY_POINT_COMMAND_MUST_BE_INCLUDED", message: `Include the entry point. ${ACCESS}` }],
            "0": {
              name: {
                _errors: [{ code: "BASE_TYPE_BAD_LENGTH", message: "Must be between 1 and 32 in length." }],
                token: SECRET,
                access_token: ACCESS,
              },
              authorization: `Bearer ${SECRET}`,
            },
          },
          access_token: ACCESS,
          authorization: `Bot ${bot}`,
          token: bot,
          headers: { authorization: `Bearer ${ACCESS}` },
        }),
        { status: 400, headers: { authorization: `Bearer ${bot}`, "x-canary": bot } },
      );
    }) as typeof fetch;
    try {
      const denied = await api("GET", "/api/health", { deploy: production("deploy-commands-400") });
      const commands = denied.json?.commands as {
        step: string;
        http_status: number;
        error_detail: {
          code: number | null;
          message: string | null;
          errors: {
            _errors: Array<{ code: string; message: string }>;
            "0": { name: { _errors: Array<{ code: string; message: string }> } };
          };
        };
      };
      assert.equal(denied.status, 200);
      assert.equal(commands.step, "commands");
      assert.equal(commands.http_status, 400);
      assert.equal(denied.json?.entry_point_handler, null);
      assert.deepEqual(commands.error_detail, {
        code: 50240,
        message: "You cannot remove this app's Entry Point command in a bulk update operation. [redacted] [redacted]",
        errors: {
          _errors: [{ code: "ENTRY_POINT_COMMAND_MUST_BE_INCLUDED", message: "Include the entry point. [redacted]" }],
          "0": {
            name: {
              _errors: [{ code: "BASE_TYPE_BAD_LENGTH", message: "Must be between 1 and 32 in length." }],
            },
          },
        },
      });
      const put = calls.find((call) => call.method === "PUT");
      assert.deepEqual(
        JSON.parse(put?.body ?? "null"),
        globalCommandPayload({ id: "900000000000000001", name: "Launch", description: "Launch Activity" }),
      );
      assert.equal(calls.filter((call) => call.method === "PUT" && call.url.includes("/guilds/")).length, 0);
      assert.equal(calls.filter((call) => call.method === "PATCH").length, 0);
      const before = calls.length;
      await api("GET", "/api/health", { deploy: production("deploy-commands-400") });
      assert.equal(calls.length, before);
      const recorded = `${denied.text}\n${logs.join("\n")}`;
      for (const canary of [SECRET, ACCESS, bot, "Bearer ", "Basic "]) {
        assert.equal(recorded.includes(canary), false, canary);
      }
    } finally {
      globalThis.fetch = originalFetch;
      console.log = originalLog;
    }
  });

  it("includes one entry-point command in the global overwrite when none exists and coalesces callers", async () => {
    rememberEnv();
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const calls: Call[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", authorization: null, body: bodyText(init?.body) });
      if (url.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: ACCESS }), { status: 200 });
      if (init?.method === "PUT" && !url.includes("/guilds/")) {
        return new Response(JSON.stringify([{ type: 4, handler: 1, name: "launch" }]), { status: 200 });
      }
      if (init?.method === "PUT") return new Response("{}", { status: 200 });
      if ((init?.method ?? "GET") === "GET") return new Response("[]", { status: 200 });
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    try {
      const gate = production("deploy-post");
      await Promise.all([ensureCommandsRegistered(gate), ensureCommandsRegistered(gate)]);
      assert.equal(calls.filter((call) => call.url.endsWith("/oauth2/token")).length, 1);
      assert.equal(calls.filter((call) => call.method === "PUT" && !call.url.includes("/guilds/")).length, 1);
      assert.equal(calls.filter((call) => call.method === "POST" && call.url.endsWith("/commands")).length, 0);
      const created = JSON.parse(calls.find((call) => call.method === "PUT" && !call.url.includes("/guilds/"))?.body ?? "null") as Array<{
        type: number;
        handler?: number;
      }>;
      const entryPoints = created.filter((command) => command.type === 4);
      assert.equal(entryPoints.length, 1);
      assert.equal(entryPoints[0]?.handler, ENTRY_POINT_APP_HANDLER);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("retries a 403 after five minutes and then stops", async () => {
    rememberEnv();
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    let allow = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: ACCESS }), { status: 200 });
      if (method === "PUT") {
        const ok = allow || url.includes("/guilds/");
        const body = ok && !url.includes("/guilds/") ? JSON.stringify([{ type: 4, handler: 1 }]) : "{}";
        return new Response(body, { status: ok ? 200 : 403 });
      }
      if (method === "GET") return new Response(JSON.stringify([{ id: "entry-1", type: 4 }]), { status: 200 });
      if (method === "PATCH") return new Response(JSON.stringify({ handler: 1 }), { status: 200 });
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const gate = production("deploy-retry");
    const start = new Date("2026-12-08T12:00:00.000Z");
    try {
      await ensureCommandsRegistered(gate, { now: start });
      const afterFailure = calls.length;
      assert.ok(afterFailure > 0);
      await ensureCommandsRegistered(gate, { now: new Date(start.getTime() + 4 * 60 * 1000) });
      assert.equal(calls.length, afterFailure);
      allow = true;
      await ensureCommandsRegistered(gate, { now: new Date(start.getTime() + REGISTRATION_RETRY_MS) });
      const health = await api("GET", "/api/health", { deploy: gate });
      assert.equal((health.json?.commands as { http_status: number; step: string }).http_status, 200);
      assert.equal((health.json?.commands as { step: string }).step, "commands");
      assert.equal(health.json?.entry_point_handler, 1);
      assert.equal(health.json?.commands_skip, null);
      const done = calls.length;
      resetCommandRegistrationMemory();
      await ensureCommandsRegistered(gate, { now: new Date(start.getTime() + 60 * 60 * 1000) });
      assert.equal(calls.length, done);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reports commands_skip on health for each gate", async () => {
    rememberEnv();
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    const preview = await api("GET", "/api/health", { deploy: { context: "deploy-preview", id: "preview-1" } });
    assert.equal(preview.json?.commands_skip, "not_production");
    assert.equal(preview.json?.commands, null);
    const branch = await api("GET", "/api/health", { deploy: { context: "branch-deploy", id: "branch-1" } });
    assert.equal(branch.json?.commands_skip, "not_production");
    const noId = await api("GET", "/api/health", { deploy: { context: "production" } });
    assert.equal(noId.json?.commands_skip, "no_deploy_id");
    assert.equal(noId.text.includes(SECRET), false);
    delete process.env.DISCORD_CLIENT_SECRET;
    const missingSecret = await api("GET", "/api/health", { deploy: production("deploy-missing") });
    assert.equal(missingSecret.json?.commands_skip, "missing_config");
    assert.equal(missingSecret.text.includes(GUILD), false);
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    delete process.env.DISCORD_TEST_GUILD_ID;
    assert.equal(commandsSkip(production("deploy-no-guild"), { secret: () => SECRET, guildId: () => undefined }), null);
  });

  it("does not open a direct connection or take the advisory lock while a retry is waiting", async () => {
    rememberEnv();
    process.env.DISCORD_CLIENT_SECRET = SECRET;
    process.env.DISCORD_TEST_GUILD_ID = GUILD;
    delete process.env.DISCORD_API_BASE;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: ACCESS }), { status: 200 });
      if (method === "PUT") return new Response("{}", { status: 403 });
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const gate = production("deploy-throttle");
    const start = new Date("2026-12-08T12:00:00.000Z");
    const OriginalClient = pg.Client;
    let constructed = 0;
    let locks = 0;
    class CountingClient extends OriginalClient {
      constructor(config?: pg.ClientConfig) {
        super(config);
        constructed += 1;
      }
    }
    const query = OriginalClient.prototype.query as (...args: unknown[]) => unknown;
    OriginalClient.prototype.query = function querySpy(this: pg.Client, ...args: unknown[]) {
      const first = args[0];
      const text =
        typeof first === "string"
          ? first
          : first && typeof first === "object" && "text" in first
            ? String((first as { text?: unknown }).text ?? "")
            : "";
      if (text.includes("pg_advisory_lock") && !text.includes("pg_advisory_unlock")) locks += 1;
      return query.apply(this, args);
    } as typeof OriginalClient.prototype.query;
    try {
      await ensureCommandsRegistered(gate, { now: start });
      pg.Client = CountingClient as typeof pg.Client;
      constructed = 0;
      locks = 0;
      await ensureCommandsRegistered(gate, { now: new Date(start.getTime() + 60_000) });
      assert.equal(constructed, 0);
      assert.equal(locks, 0);
    } finally {
      pg.Client = OriginalClient;
      OriginalClient.prototype.query = query as typeof OriginalClient.prototype.query;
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
