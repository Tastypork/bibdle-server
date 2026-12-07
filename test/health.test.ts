import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { closePool, sql } from "../src/db.ts";
import { HEALTH_ENV_NAMES } from "../src/health.ts";
import { loadCorpus } from "./corpus.ts";
import { api, useDatabase } from "./harness.ts";

useDatabase();

const CANARIES: Record<string, string> = {
  DISCORD_BOT_TOKEN: "canary-discord-bot-token-9f3a2c",
  DISCORD_PUBLIC_KEY: "canary-discord-public-key-9f3a2c",
  DISCORD_CLIENT_SECRET: "canary-discord-client-secret-9f3a2c",
  BIBDLE_PUZZLE_KEY: "canary-puzzle-key-AGE-SECRET-9f3a2c",
  BIBDLE_SESSION_SECRET: "canary-session-secret-9f3a2c",
  DISCORD_TEST_GUILD_ID: "canary-test-guild-9f3a2c",
};

const previous = new Map<string, string | undefined>();

afterEach(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  previous.clear();
});

function setCanaries(): void {
  for (const [name, value] of Object.entries(CANARIES)) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
}

describe("GET /api/health", () => {
  it("reports set flags, a database ping, and a puzzle count without echoing secrets", async () => {
    await loadCorpus();
    setCanaries();
    const databaseUrl = process.env.DATABASE_URL ?? "";
    const response = await api("GET", "/api/health");
    assert.equal(response.status, 200);
    const body = response.json as {
      env: Record<string, boolean>;
      db_ok: boolean;
      content_imported: number;
    };
    for (const name of HEALTH_ENV_NAMES) {
      assert.equal(typeof body.env[name], "boolean");
      assert.equal(body.env[name], true);
    }
    assert.equal(body.db_ok, true);
    const count = await sql().one<{ count: number }>("SELECT count(*)::int AS count FROM puzzles");
    assert.equal(body.content_imported, Number(count?.count));
    assert.ok(body.content_imported > 0);
    for (const value of Object.values(CANARIES)) {
      assert.equal(response.text.includes(value), false, value);
      assert.equal(response.text.includes(value.slice(0, 18)), false, value.slice(0, 18));
    }
    assert.equal(response.text.includes(databaseUrl), false);
    assert.equal(response.text.includes("bibdle:bibdle"), false);

    delete process.env.DISCORD_TEST_GUILD_ID;
    const missing = await api("GET", "/api/health");
    assert.equal((missing.json?.env as { DISCORD_TEST_GUILD_ID: boolean }).DISCORD_TEST_GUILD_ID, false);
  });

  it("does not echo a database url when the ping fails", async () => {
    const saved = process.env.DATABASE_URL;
    await closePool();
    process.env.DATABASE_URL = "postgres://canary-database-url-zz@127.0.0.1:1/nope";
    try {
      const response = await api("GET", "/api/health");
      assert.equal(response.json?.db_ok, false);
      assert.equal(response.json?.content_imported, null);
      assert.equal(response.text.includes("canary-database-url-zz"), false);
      assert.equal(response.text.includes("127.0.0.1:1"), false);
    } finally {
      process.env.DATABASE_URL = saved;
      await closePool();
    }
  });

  it("fails closed when DATABASE_URL is unset", async () => {
    const saved = process.env.DATABASE_URL;
    await closePool();
    delete process.env.DATABASE_URL;
    try {
      const health = await api("GET", "/api/health");
      assert.equal(health.status, 200);
      const envFlags = health.json?.env as { DATABASE_URL: boolean };
      assert.equal(envFlags.DATABASE_URL, false);
      assert.equal(health.json?.db_ok, false);
      assert.equal(health.json?.content_imported, null);
      const day = await api("GET", "/api/day");
      assert.equal(day.status, 503);
      assert.equal((day.json?.error as { code: string }).code, "db_not_configured");
      const practice = await api("POST", "/api/practice/classic/next", { body: { seen_ids: [] } });
      assert.equal(practice.status, 503);
      assert.equal((practice.json?.error as { code: string }).code, "db_not_configured");
      assert.equal(health.text.includes("postgres://"), false);
      assert.equal(day.text.includes("postgres://"), false);
      assert.equal(practice.text.includes(saved ?? "postgres://"), false);
      assert.equal(day.text.includes("127.0.0.1"), false);
    } finally {
      if (saved === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved;
      await closePool();
    }
  });
});
