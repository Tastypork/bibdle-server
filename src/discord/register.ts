import { sql, withCommandLock } from "../db.ts";
import { env } from "../env.ts";
import { discordApiBase } from "./api.ts";
import { slashCommands } from "./commands.ts";
import { DISCORD_APPLICATION_ID } from "./constants.ts";

/** Discord APP_HANDLER. Value 2 is DISCORD_LAUNCH_ACTIVITY and is not sent. */
export const ENTRY_POINT_APP_HANDLER = 1;

export type CommandStep = "token" | "commands";

export type CommandRegistration = {
  guild_id: string;
  names: string[];
  http_status: number;
  deploy_id: string;
  at: string;
  step: CommandStep;
  entry_point_handler: number | null;
};

export type CommandRegistrationSource = {
  context(): string | undefined;
  deployId(): string | undefined;
  clientSecret(): string | undefined;
  guildId(): string | undefined;
};

const GUILD_ID = /^\d{2,32}$/;

let rememberedDeploy: string | undefined;
const inflight = new Map<string, Promise<void>>();

function defaultSource(): CommandRegistrationSource {
  return {
    context: () => env("CONTEXT"),
    deployId: () => env("DEPLOY_ID"),
    clientSecret: () => env("DISCORD_CLIENT_SECRET"),
    guildId: () => env("DISCORD_TEST_GUILD_ID"),
  };
}

export function resetCommandRegistrationMemory(): void {
  rememberedDeploy = undefined;
  inflight.clear();
}

export function commandNames(): string[] {
  return slashCommands.map((command) => command.name);
}

export function oauthTokenUrl(): string {
  const configured = env("DISCORD_API_BASE");
  if (!configured) return "https://discord.com/api/oauth2/token";
  return `${configured.replace(/\/v\d+\/?$/, "").replace(/\/+$/, "")}/oauth2/token`;
}

function registeredAt(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

export async function latestCommandRegistration(): Promise<CommandRegistration | null> {
  const row = await sql().one<{
    deploy_id: string;
    guild_id: string;
    names: unknown;
    http_status: number | string;
    step: unknown;
    entry_point_handler: number | null;
    registered_at: unknown;
  }>(
    `SELECT deploy_id, guild_id, names, http_status, step, entry_point_handler, registered_at
     FROM command_registrations
     ORDER BY registered_at DESC, deploy_id DESC
     LIMIT 1`,
  );
  if (!row) return null;
  const at = registeredAt(row.registered_at);
  const step = row.step === "token" || row.step === "commands" ? row.step : undefined;
  if (!at || !step) return null;
  const names = Array.isArray(row.names) ? row.names.filter((name): name is string => typeof name === "string") : [];
  return {
    guild_id: row.guild_id,
    names,
    http_status: Number(row.http_status),
    deploy_id: row.deploy_id,
    at,
    step,
    entry_point_handler: typeof row.entry_point_handler === "number" ? row.entry_point_handler : null,
  };
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function clientCredentials(secret: string): Promise<{ status: number; accessToken?: string }> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "applications.commands.update",
  });
  const basic = Buffer.from(`${DISCORD_APPLICATION_ID}:${secret}`).toString("base64");
  const response = await fetch(oauthTokenUrl(), {
    method: "POST",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) {
    await discard(response);
    return { status: response.status };
  }
  try {
    const parsed = (await response.json()) as { access_token?: unknown };
    const accessToken = typeof parsed.access_token === "string" && parsed.access_token ? parsed.access_token : undefined;
    return { status: response.status, accessToken };
  } catch {
    return { status: response.status };
  }
}

async function putGuildCommands(accessToken: string, guildId: string): Promise<number> {
  const response = await fetch(`${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/guilds/${guildId}/commands`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(slashCommands),
  });
  await discard(response);
  return response.status;
}

async function upsertEntryPoint(accessToken: string): Promise<number | null> {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
  const listed = await fetch(`${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/commands`, { headers });
  if (!listed.ok) {
    await discard(listed);
    console.log(`command registration entry_point ${listed.status}: launch`);
    return null;
  }
  let existingId = "";
  try {
    const commands = (await listed.json()) as Array<{ id?: unknown; type?: unknown }>;
    const found = commands.find((command) => command.type === 4 && typeof command.id === "string");
    if (found && typeof found.id === "string") existingId = found.id;
  } catch {
    console.log(`command registration entry_point ${listed.status}: launch`);
    return null;
  }
  const saved = await fetch(
    existingId
      ? `${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/commands/${existingId}`
      : `${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/commands`,
    {
      method: existingId ? "PATCH" : "POST",
      headers,
      body: JSON.stringify(
        existingId
          ? { handler: ENTRY_POINT_APP_HANDLER }
          : { name: "launch", description: "Open Bibdle", type: 4, handler: ENTRY_POINT_APP_HANDLER },
      ),
    },
  );
  console.log(`command registration entry_point ${saved.status}: launch`);
  if (!saved.ok) {
    await discard(saved);
    return null;
  }
  try {
    const parsed = (await saved.json()) as { handler?: unknown };
    return typeof parsed.handler === "number" ? parsed.handler : null;
  } catch {
    return null;
  }
}

async function storeRegistration(input: {
  deployId: string;
  guildId: string;
  status: number;
  step: CommandStep;
  handler: number | null;
}): Promise<void> {
  const names = commandNames();
  await sql().all(
    `INSERT INTO command_registrations (deploy_id, guild_id, names, http_status, step, entry_point_handler)
     VALUES ($1, $2, $3::text[], $4, $5, $6)
     ON CONFLICT (deploy_id) DO NOTHING`,
    [input.deployId, input.guildId, names, input.status, input.step, input.handler],
  );
  console.log(`command registration ${input.step} ${input.status}: ${names.join(", ")}`);
}

async function registerDeploy(deployId: string, source: CommandRegistrationSource): Promise<void> {
  await withCommandLock(async () => {
    if (rememberedDeploy === deployId) return;
    const existing = await sql().one(`SELECT 1 AS ok FROM command_registrations WHERE deploy_id = $1`, [deployId]);
    if (existing) {
      rememberedDeploy = deployId;
      return;
    }
    const secret = source.clientSecret();
    const guildId = source.guildId();
    if (!secret || !guildId || !GUILD_ID.test(guildId)) {
      rememberedDeploy = deployId;
      return;
    }
    const token = await clientCredentials(secret);
    if (!token.accessToken) {
      await storeRegistration({ deployId, guildId, status: token.status, step: "token", handler: null });
      rememberedDeploy = deployId;
      return;
    }
    const status = await putGuildCommands(token.accessToken, guildId);
    const handler = status >= 200 && status < 300 ? await upsertEntryPoint(token.accessToken) : null;
    await storeRegistration({ deployId, guildId, status, step: "commands", handler });
    rememberedDeploy = deployId;
  });
}

/**
 * Once per production deploy, overwrite the test guild's commands and upsert
 * the single global entry-point command. Other contexts return before the
 * client secret is read. Nothing thrown here escapes to the caller.
 */
export async function ensureCommandsRegistered(source: CommandRegistrationSource = defaultSource()): Promise<void> {
  if (source.context() !== "production") return;
  const deployId = source.deployId()?.trim();
  if (!deployId || rememberedDeploy === deployId) return;
  const pending = inflight.get(deployId);
  if (pending) return pending;
  const run = registerDeploy(deployId, source)
    .catch(() => undefined)
    .finally(() => {
      if (inflight.get(deployId) === run) inflight.delete(deployId);
    });
  inflight.set(deployId, run);
  return run;
}
