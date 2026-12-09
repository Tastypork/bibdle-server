import { entryPointSeedFromList, globalCommandPayload } from "../src/discord/commands.ts";
import { discordErrorDetail } from "../src/discord/error-detail.ts";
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

let seed = null;
try {
  const listed = await fetch(globalCommandsUrl(), { headers });
  if (listed.ok) seed = entryPointSeedFromList(await listed.json());
  else await listed.body?.cancel().catch(() => undefined);
} catch {
  seed = null;
}

const response = await fetch(globalCommandsUrl(), {
  method: "PUT",
  headers,
  body: JSON.stringify(globalCommandPayload(seed)),
});
if (!response.ok) {
  let code = "";
  const text = await response.text().catch(() => "");
  try {
    const detail = discordErrorDetail(JSON.parse(text), [token]);
    if (typeof detail?.code === "number") code = `, code ${detail.code}`;
  } catch {
    code = "";
  }
  console.error(`Discord command registration failed (${response.status}${code}).`);
  process.exit(1);
}
const body = (await response.json()) as Array<{ name?: string }>;
console.log(`Registered ${body.map((command) => command.name).join(", ")} globally.`);

if (guildId) {
  const cleared = await fetch(guildCommandsUrl(guildId), { method: "PUT", headers, body: "[]" });
  await cleared.body?.cancel().catch(() => undefined);
  console.log(`Cleared guild commands on ${guildId} (${cleared.status}).`);
}
