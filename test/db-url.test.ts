import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { directDatabaseUrl } from "../src/db.ts";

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
});
