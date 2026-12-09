import { slashCommands } from "../src/discord/commands.ts";
import { globalCommandsUrl, guildCommandsUrl } from "../src/discord/register.ts";
import { env } from "../src/env.ts";

const token = env("DISCORD_BOT_TOKEN");
const guildId = env("DISCORD_TEST_GUILD_ID");
if (!token) {
  console.error("Set DISCORD_BOT_TOKEN.");
  process.exit(1);
}

const headers = {
  authorization: `Bot ${token}`,
  "content-type": "application/json",
};

const response = await fetch(globalCommandsUrl(), {
  method: "PUT",
  headers,
  body: JSON.stringify(slashCommands),
});
if (!response.ok) {
  console.error(`Discord command registration failed (${response.status}).`);
  process.exit(1);
}
const body = (await response.json()) as Array<{ name?: string }>;
console.log(`Registered ${body.map((command) => command.name).join(", ")} globally.`);

if (guildId) {
  const cleared = await fetch(guildCommandsUrl(guildId), { method: "PUT", headers, body: "[]" });
  console.log(`Cleared guild commands on ${guildId} (${cleared.status}).`);
}
