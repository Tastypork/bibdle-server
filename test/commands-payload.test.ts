import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ENTRY_POINT_APP_HANDLER,
  entryPointSeedFromList,
  globalCommandPayload,
  type GlobalCommand,
} from "../src/discord/commands.ts";

const CHAT_NAME = /^[-_\u02BC\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;

function assertValidGlobalPayload(payload: GlobalCommand[]): void {
  assert.equal(payload.filter((command) => command.type === 4).length, 1);
  const encoded = JSON.stringify(payload);
  assert.equal(encoded.includes("dm_permission"), false);
  assert.equal(encoded.includes("default_permission"), false);
  assert.equal(encoded.includes('"handler":2'), false);
  const names = new Set<string>();
  for (const command of payload) {
    assert.deepEqual(command.integration_types, [0]);
    assert.deepEqual(command.contexts, [0, 1]);
    assert.equal(command.contexts.includes(2 as never), false);
    assert.equal(command.integration_types.includes(1 as never), false);
    assert.equal(command.description.length >= 1 && command.description.length <= 100, true, command.name);
    if (command.type === 1) {
      assert.equal("handler" in command, false);
      assert.equal(CHAT_NAME.test(command.name), true, command.name);
      assert.equal(command.name, command.name.toLowerCase());
      assert.ok(command.options.length <= 25);
      const optionNames = new Set<string>();
      for (const option of command.options) {
        assert.equal(optionNames.has(option.name), false, option.name);
        optionNames.add(option.name);
        assert.equal(CHAT_NAME.test(option.name), true, option.name);
        assert.equal(option.name, option.name.toLowerCase());
        assert.equal(option.description.length >= 1 && option.description.length <= 100, true);
        assert.equal(option.type, 3);
        assert.ok((option.choices?.length ?? 0) <= 25);
        for (const choice of option.choices ?? []) {
          assert.equal(choice.name.length >= 1 && choice.name.length <= 100, true, choice.name);
          assert.equal(typeof choice.value, "string");
          assert.ok(choice.value.length <= 100);
        }
      }
    } else {
      assert.equal(command.handler, ENTRY_POINT_APP_HANDLER);
      assert.equal(command.handler, 1);
      assert.equal("options" in command, false);
      assert.equal(command.name.length >= 1 && command.name.length <= 32, true);
      assert.equal(/[\u0000-\u001f\u007f]/.test(command.name), false);
      if (command.id !== undefined) assert.match(command.id, /^\d{17,20}$/);
    }
    const key = `${command.type}:${command.name}`;
    assert.equal(names.has(key), false, key);
    names.add(key);
  }
}

describe("global command payload", () => {
  it("sends one app-handled entry point and consistent guild contexts", () => {
    const payload = globalCommandPayload();
    assertValidGlobalPayload(payload);
    const entry = payload.find((command) => command.type === 4);
    assert.equal(entry?.name, "launch");
    assert.equal(entry?.description, "Open Bibdle");
    assert.equal(entry && "id" in entry ? entry.id : undefined, undefined);
    assert.deepEqual(
      payload.map((command) => command.name),
      ["start", "scoreboard", "leaderboard", "launch"],
    );
  });

  it("keeps an existing entry point id and name, and never sends a second one", () => {
    const listed = [
      { id: "not-a-snowflake", type: 4, name: "skip", description: "Skip" },
      {
        id: "900000000000000001",
        type: 4,
        name: "Launch",
        description: "Launch Activity",
        handler: 2,
        dm_permission: false,
        integration_types: [0, 1],
        contexts: [0, 1, 2],
      },
      { id: "900000000000000002", type: 4, name: "Other", description: "Other" },
    ];
    const seed = entryPointSeedFromList(listed);
    assert.deepEqual(seed, { id: "not-a-snowflake", name: "skip", description: "Skip" });
    const dropped = globalCommandPayload(seed);
    assertValidGlobalPayload(dropped);
    const droppedEntry = dropped.find((command) => command.type === 4);
    assert.equal(droppedEntry?.name, "skip");
    assert.equal(droppedEntry && "id" in droppedEntry ? droppedEntry.id : undefined, undefined);

    const kept = globalCommandPayload({
      id: "900000000000000001",
      name: "Launch",
      description: "Launch Activity",
    });
    assertValidGlobalPayload(kept);
    const entry = kept.find((command) => command.type === 4);
    assert.equal(entry?.name, "Launch");
    assert.equal(entry?.description, "Launch Activity");
    assert.equal(entry && "id" in entry ? entry.id : undefined, "900000000000000001");
    assert.equal(entry?.handler, 1);
  });

  it("replaces an unusable entry-point name or description", () => {
    const payload = globalCommandPayload({
      name: "x".repeat(33),
      description: `bad\nname`,
    });
    assertValidGlobalPayload(payload);
    const entry = payload.find((command) => command.type === 4);
    assert.equal(entry?.name, "launch");
    assert.equal(entry?.description, "Open Bibdle");
  });
});
