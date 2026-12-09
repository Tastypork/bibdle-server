import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COMMAND_ERROR_DETAIL_MAX_CHARS, discordErrorDetail } from "../src/discord/error-detail.ts";

const SECRET = "sentinel-client-secret-zz";
const ACCESS = "sentinel-access-token-zz";
const BOT = "canary-discord-bot-token-zz";

describe("discord error detail", () => {
  it("keeps code, message, and field errors without secret canaries", () => {
    const detail = discordErrorDetail(
      {
        code: 50240,
        message: `You cannot remove this app's Entry Point command. ${SECRET}`,
        errors: {
          _errors: [{ code: "ENTRY_POINT_COMMAND_MUST_BE_INCLUDED", message: `Include it. Bearer ${ACCESS}` }],
          "0": {
            name: {
              _errors: [{ code: "BASE_TYPE_BAD_LENGTH", message: "Must be between 1 and 32 in length." }],
              token: SECRET,
              access_token: ACCESS,
            },
            authorization: `Bot ${BOT}`,
          },
        },
        access_token: ACCESS,
        authorization: `Bearer ${ACCESS}`,
        token: BOT,
        headers: { authorization: `Basic ${SECRET}` },
      },
      [SECRET, ACCESS, BOT],
    );
    assert.deepEqual(detail, {
      code: 50240,
      message: "You cannot remove this app's Entry Point command. [redacted]",
      errors: {
        _errors: [{ code: "ENTRY_POINT_COMMAND_MUST_BE_INCLUDED", message: "Include it. [redacted]" }],
        "0": {
          name: {
            _errors: [{ code: "BASE_TYPE_BAD_LENGTH", message: "Must be between 1 and 32 in length." }],
          },
        },
      },
    });
    const encoded = JSON.stringify(detail);
    for (const canary of [SECRET, ACCESS, BOT]) assert.equal(encoded.includes(canary), false, canary);
  });

  it("drops oauth bodies that are not Discord's code, message, and errors", () => {
    assert.equal(discordErrorDetail({ error: SECRET, access_token: ACCESS, error_description: BOT }, [SECRET, ACCESS, BOT]), null);
  });

  it("redacts a bearer token even when that token was not supplied", () => {
    const token = "unknown-bearer-token-value";
    const detail = discordErrorDetail({ code: 0, message: `Authorization: Bearer ${token} rejected` }, []);
    assert.equal(detail?.message?.includes(token), false);
    assert.equal(detail?.code, 0);
  });

  it("clips the stored detail to a sane length", () => {
    const errors: Record<string, unknown> = {};
    for (let index = 0; index < 80; index += 1) {
      errors[`field${index}`] = {
        _errors: [{ code: "TOO_BIG", message: `${SECRET} ${"x".repeat(400)}` }],
        token: ACCESS,
      };
    }
    const detail = discordErrorDetail(
      { code: 50035, message: `${"m".repeat(500)}${SECRET}`, errors },
      [SECRET, ACCESS],
    );
    const encoded = JSON.stringify(detail);
    assert.ok(encoded.length <= COMMAND_ERROR_DETAIL_MAX_CHARS);
    assert.equal(encoded.includes(SECRET), false);
    assert.equal(encoded.includes(ACCESS), false);
    assert.equal(detail?.code, 50035);
    assert.ok((detail?.message?.length ?? 0) <= 300);
  });
});