import { sql, withCommandLock } from "../db.ts";
import { env } from "../env.ts";
import { discordApiBase } from "./api.ts";
import { slashCommands } from "./commands.ts";
import { DISCORD_APPLICATION_ID } from "./constants.ts";

/** Discord APP_HANDLER. Value 2 is DISCORD_LAUNCH_ACTIVITY and is not sent. */
export const ENTRY_POINT_APP_HANDLER = 1;

export type CommandStep = "token" | "commands" | "entry_point";

export type CommandsSkip = "not_production" | "no_deploy_id" | "missing_config";

/** Netlify Functions `context.deploy`. Absent values do not register. */
export type DeployGate = {
  context?: string;
  id?: string;
};

export const REGISTRATION_RETRY_MS = 5 * 60 * 1000;

export type CommandRegistration = {
  names: string[];
  http_status: number;
  deploy_id: string;
  at: string;
  step: CommandStep;
  entry_point_handler: number | null;
};

type CredentialReaders = {
  secret: () => string | undefined;
  guildId: () => string | undefined;
};

const GUILD_ID = /^\d{2,32}$/;

/** Discord's command endpoint for this app. Commands registered here appear in every server that installs it. */
export function globalCommandsUrl(): string {
  return `${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/commands`;
}

export function guildCommandsUrl(guildId: string): string {
  return `${discordApiBase()}/applications/${DISCORD_APPLICATION_ID}/guilds/${guildId}/commands`;
}

const completedDeploys = new Set<string>();
const inflight = new Map<string, Promise<CommandsSkip | null>>();
/** Epoch ms when this instance may retry a failed deploy. Skips the direct connection until then. */
const retryNotBefore = new Map<string, number>();

function readersFromEnv(): CredentialReaders {
  return {
    secret: () => env("DISCORD_CLIENT_SECRET"),
    guildId: () => env("DISCORD_TEST_GUILD_ID"),
  };
}

export function resetCommandRegistrationMemory(): void {
  completedDeploys.clear();
  inflight.clear();
  retryNotBefore.clear();
}

/** Fail closed. The client secret is read only after a production deploy id is present. */
export function commandsSkip(gate: DeployGate | undefined, readers: CredentialReaders = readersFromEnv()): CommandsSkip | null {
  if (gate?.context !== "production") return "not_production";
  if (!gate.id?.trim()) return "no_deploy_id";
  if (!readers.secret()) return "missing_config";
  return null;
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
    names: unknown;
    http_status: number | string;
    step: unknown;
    entry_point_handler: number | null;
    registered_at: unknown;
  }>(
    `SELECT deploy_id, names, http_status, step, entry_point_handler, registered_at
     FROM command_registrations
     ORDER BY registered_at DESC, deploy_id DESC
     LIMIT 1`,
  );
  if (!row) return null;
  const at = registeredAt(row.registered_at);
  const step = row.step === "token" || row.step === "commands" || row.step === "entry_point" ? row.step : undefined;
  if (!at || !step) return null;
  const names = Array.isArray(row.names) ? row.names.filter((name): name is string => typeof name === "string") : [];
  return {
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

async function putCommands(accessToken: string, url: string, commands: unknown[]): Promise<number> {
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(commands),
  });
  await discard(response);
  return response.status;
}

/** Guild commands shadow global ones, so a leftover test-guild copy is removed. Failure here does not fail registration. */
async function clearGuildCommands(accessToken: string, guildId: string | undefined): Promise<void> {
  if (!guildId || !GUILD_ID.test(guildId)) return;
  try {
    const status = await putCommands(accessToken, guildCommandsUrl(guildId), []);
    console.log(`command registration guild_cleanup ${status}`);
  } catch {
    console.log("command registration guild_cleanup 0");
  }
}

async function upsertEntryPoint(accessToken: string): Promise<{ status: number; handler: number | null }> {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
  const listed = await fetch(globalCommandsUrl(), { headers });
  if (!listed.ok) {
    await discard(listed);
    console.log(`command registration entry_point ${listed.status}: launch`);
    return { status: listed.status, handler: null };
  }
  let existingId = "";
  try {
    const commands = (await listed.json()) as Array<{ id?: unknown; type?: unknown }>;
    const found = commands.find((command) => command.type === 4 && typeof command.id === "string");
    if (found && typeof found.id === "string") existingId = found.id;
  } catch {
    console.log("command registration entry_point 0: launch");
    return { status: 0, handler: null };
  }
  const saved = await fetch(
    existingId
      ? `${globalCommandsUrl()}/${existingId}`
      : globalCommandsUrl(),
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
    return { status: saved.status, handler: null };
  }
  try {
    const parsed = (await saved.json()) as { handler?: unknown };
    return { status: saved.status, handler: typeof parsed.handler === "number" ? parsed.handler : null };
  } catch {
    return { status: saved.status, handler: null };
  }
}

function is2xx(status: number): boolean {
  return status >= 200 && status < 300;
}

async function storeRegistration(input: {
  deployId: string;
  status: number;
  step: CommandStep;
  handler: number | null;
  complete: boolean;
  at: Date;
}): Promise<void> {
  const names = commandNames();
  await sql().all(
    `INSERT INTO command_registrations (
       deploy_id, names, http_status, step, entry_point_handler, complete, registered_at
     ) VALUES ($1, $2::text[], $3, $4, $5, $6, $7)
     ON CONFLICT (deploy_id) DO UPDATE SET
       names = EXCLUDED.names,
       http_status = EXCLUDED.http_status,
       step = EXCLUDED.step,
       entry_point_handler = EXCLUDED.entry_point_handler,
       complete = EXCLUDED.complete,
       registered_at = EXCLUDED.registered_at`,
    [input.deployId, names, input.status, input.step, input.handler, input.complete, input.at.toISOString()],
  );
  console.log(`command registration ${input.step} ${input.status}: ${names.join(", ")}`);
}

type RegistrationRow = { complete: boolean; registered_at: unknown };

async function registrationRow(deployId: string): Promise<RegistrationRow | undefined> {
  return sql().one<RegistrationRow>(
    `SELECT complete, registered_at FROM command_registrations WHERE deploy_id = $1`,
    [deployId],
  );
}

function retryWaiting(row: RegistrationRow, now: Date): boolean {
  if (row.complete) return true;
  const at = registeredAt(row.registered_at);
  if (!at) return false;
  return now.getTime() - Date.parse(at) < REGISTRATION_RETRY_MS;
}

async function registerDeploy(deployId: string, readers: CredentialReaders, now: Date): Promise<void> {
  await withCommandLock(async () => {
    if (completedDeploys.has(deployId)) return;
    const existing = await registrationRow(deployId);
    if (existing?.complete) {
      completedDeploys.add(deployId);
      retryNotBefore.delete(deployId);
      return;
    }
    if (existing && retryWaiting(existing, now)) {
      const at = registeredAt(existing.registered_at);
      if (at) retryNotBefore.set(deployId, Date.parse(at) + REGISTRATION_RETRY_MS);
      return;
    }
    const secret = readers.secret();
    if (!secret) return;
    let status = 0;
    let step: CommandStep = "token";
    let handler: number | null = null;
    let complete = false;
    try {
      const token = await clientCredentials(secret);
      if (!token.accessToken) {
        status = token.status;
      } else {
        status = await putCommands(token.accessToken, globalCommandsUrl(), slashCommands);
        step = "commands";
        if (is2xx(status)) {
          const entry = await upsertEntryPoint(token.accessToken);
          if (!is2xx(entry.status)) {
            status = entry.status;
            step = "entry_point";
          } else {
            handler = entry.handler;
            complete = true;
            await clearGuildCommands(token.accessToken, readers.guildId());
          }
        }
      }
    } catch {
      status = 0;
    }
    await storeRegistration({ deployId, status, step, handler, complete, at: now });
    if (complete) {
      completedDeploys.add(deployId);
      retryNotBefore.delete(deployId);
      return;
    }
    retryNotBefore.set(deployId, now.getTime() + REGISTRATION_RETRY_MS);
  });
}

/**
 * Registers from the Netlify function deploy context. A non-production context,
 * a missing deploy id, or missing Discord config does not call Discord.
 * A failed attempt is retried at most once every five minutes until both the
 * global command PUT and the entry-point upsert return 2xx.
 */
export async function ensureCommandsRegistered(
  gate?: DeployGate,
  options?: { now?: Date; readers?: CredentialReaders },
): Promise<CommandsSkip | null> {
  const readers = options?.readers ?? readersFromEnv();
  const skip = commandsSkip(gate, readers);
  if (skip) return skip;
  const deployId = gate?.id?.trim() ?? "";
  if (completedDeploys.has(deployId)) return null;
  const now = options?.now ?? new Date();
  const notBefore = retryNotBefore.get(deployId);
  if (notBefore !== undefined && now.getTime() < notBefore) return null;
  const pending = inflight.get(deployId);
  if (pending) return pending;
  const run = registerDeploy(deployId, readers, now)
    .then(() => null)
    .catch(() => null)
    .finally(() => {
      if (inflight.get(deployId) === run) inflight.delete(deployId);
    });
  inflight.set(deployId, run);
  return run;
}
