import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { closePool, directDatabaseUrl, postgresConfig, sql } from "../src/db.ts";
import { DbTlsRequiredError } from "../src/errors.ts";
import { api, useDatabase } from "./harness.ts";

useDatabase();

describe("direct database url", () => {
  it("removes -pooler from the host and keeps sslmode and the query", () => {
    const pooled =
      "postgresql://user:secret@ep-cool-darkness-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    const direct = directDatabaseUrl(pooled);
    assert.equal(
      direct,
      "postgresql://user:secret@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
    );
    const parsed = new URL(direct);
    assert.equal(parsed.hostname, "ep-cool-darkness-123456.us-east-2.aws.neon.tech");
    assert.equal(parsed.hostname.includes("-pooler"), false);
    assert.equal(parsed.searchParams.get("sslmode"), "require");
    assert.equal(parsed.searchParams.get("channel_binding"), "require");
    assert.equal(parsed.username, "user");
    assert.equal(parsed.pathname, "/neondb");

    const alreadyDirect =
      "postgresql://user:secret@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    assert.equal(directDatabaseUrl(alreadyDirect), alreadyDirect);

    const local = "postgres://bibdle:bibdle@127.0.0.1:5432/bibdle?application_name=bibdle";
    assert.equal(directDatabaseUrl(local), local);
    assert.equal(new URL(directDatabaseUrl(local)).searchParams.get("application_name"), "bibdle");
  });

  it("verifies the certificate for a Neon pooled URL with sslmode=require", () => {
    const pooled =
      "postgresql://user:secret@ep-cool-darkness-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    const config = postgresConfig(pooled);
    assert.equal(typeof config.ssl, "object");
    const ssl = config.ssl as { rejectUnauthorized?: boolean; checkServerIdentity?: unknown };
    assert.equal(ssl.rejectUnauthorized, true);
    assert.equal(ssl.checkServerIdentity, undefined);
    for (const mode of ["prefer", "verify-ca", "verify-full"]) {
      const sibling = postgresConfig(pooled.replace("sslmode=require", `sslmode=${mode}`));
      const siblingSsl = sibling.ssl as { rejectUnauthorized?: boolean; checkServerIdentity?: unknown };
      assert.equal(siblingSsl.rejectUnauthorized, true);
      assert.equal(siblingSsl.checkServerIdentity, undefined);
    }
  });

  it("refuses a remote URL without verified TLS", async () => {
    const remote = "postgres://canary-remote-user:canary-secret@192.0.2.1:5432/neondb";
    assert.throws(() => postgresConfig(remote), (error) => error instanceof DbTlsRequiredError && error.code === "db_tls_required");
    assert.throws(
      () => postgresConfig(`${remote}?sslmode=disable`),
      (error) => error instanceof DbTlsRequiredError,
    );
    assert.throws(
      () => postgresConfig(`${remote}?sslmode=no-verify`),
      (error) => error instanceof DbTlsRequiredError,
    );
    assert.throws(
      () => postgresConfig(`${remote}?sslmode=bogus`),
      (error) => error instanceof DbTlsRequiredError,
    );

    const saved = process.env.DATABASE_URL;
    await closePool();
    process.env.DATABASE_URL = remote;
    try {
      const health = await api("GET", "/api/health");
      assert.equal(health.status, 200);
      assert.equal(health.json?.db_ok, false);
      const day = await api("GET", "/api/day");
      assert.equal(day.status, 503);
      assert.equal((day.json?.error as { code: string }).code, "db_tls_required");
      assert.equal(health.text.includes("192.0.2.1"), false);
      assert.equal(day.text.includes("192.0.2.1"), false);
      assert.equal(day.text.includes("canary-remote-user"), false);
      assert.equal(day.text.includes("canary-secret"), false);
    } finally {
      if (saved === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved;
      await closePool();
    }

    const migrated = spawnSync(process.execPath, ["--import", "tsx", "scripts/migrate.ts"], {
      env: { ...process.env, DATABASE_URL: `${remote}?sslmode=disable` },
      encoding: "utf8",
    });
    assert.equal(migrated.status, 0, migrated.stderr);
    const log = `${migrated.stdout}${migrated.stderr}`;
    assert.match(log, /skipping migrations/);
    assert.equal(log.includes("192.0.2.1"), false);
    assert.equal(log.includes("canary-remote-user"), false);
    assert.equal(log.includes("canary-secret"), false);
  });

  it("connects to localhost without sslmode", async () => {
    for (const url of [
      "postgres://bibdle:bibdle@127.0.0.1:5432/bibdle",
      "postgres://bibdle:bibdle@localhost:5432/bibdle",
    ]) {
      const config = postgresConfig(url);
      assert.ok(config.ssl === undefined || config.ssl === false);
    }
    const row = await sql().one<{ ok: number }>("SELECT 1 AS ok");
    assert.equal(Number(row?.ok), 1);
  });
});
