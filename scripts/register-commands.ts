import { discordApiBase } from "../src/discord/api.ts";
import { slashCommands } from "../src/discord/commands.ts";
import { DISCORD_APPLICATION_ID } from "../src/discord/constants.ts";
import { env } from "../src/env.ts";

const token = env("DISCORD_BOT_TOKEN");
const guildId = env("DISCORD_TEST_GUILD_ID");
if (!token || !guildId) {
  console.error("Set DISCORD_BOT_TOKEN and DISCORD_TEST_GUILD_ID. Commands are registered only to that test guild.");
  process.exit(1);
}

const response = await fetch(`${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/guilds/${guildId}/commands`, {
  method: "PUT",
  headers: {
    authorization: `Bot ${token}`,
    "content-type": "application/json",
  },
  body: JSON.stringify(slashCommands),
});
if (!response.ok) {
  console.error(`Discord command registration failed (${response.status}).`);
  process.exit(1);
}
const body = (await response.json()) as Array<{ name?: string }>;
console.log(`Registered ${body.map((command) => command.name).join(", ")} on guild ${guildId}.`);
