import { sql, withCommandLock } from "../db.ts";
import { env } from "../env.ts";
import { discordApiBase } from "./api.ts";
import {
  ENTRY_POINT_APP_HANDLER,
  entryPointCommand,
  entryPointSeedFromList,
  globalCommandPayload,
  slashCommands,
  type EntryPointSeed,
} from "./commands.ts";
import { DISCORD_APPLICATION_ID } from "./constants.ts";
import { discordErrorDetail, type CommandErrorDetail } from "./error-detail.ts";

export { ENTRY_POINT_APP_HANDLER };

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
  /** Sanitized Discord error body, or null when that attempt did not keep one. */
  error_detail: CommandErrorDetail | null;
};

type CredentialReaders = {
  secret: () => string | undefined;
  guildId: () => string | undefined;
};

type DiscordResult = {
  status: number;
  json: unknown;
  detail: CommandErrorDetail | null;
};

const GUILD_ID = /^\d{2,32}$/;
const ERROR_BODY_MAX = 32_000;
const SECRET_ENV = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_PUBLIC_KEY",
  "BIBDLE_PUZZLE_KEY",
  "BIBDLE_SESSION_SECRET",
  "DATABASE_URL",
  "DISCORD_TEST_GUILD_ID",
] as const;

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

function registrationSecrets(extra: Array<string | undefined>): string[] {
  const values: string[] = [];
  for (const name of SECRET_ENV) {
    const value = env(name);
    if (value && value.length >= 8) values.push(value);
  }
  for (const value of extra) {
    if (value && value.length >= 8) values.push(value);
  }
  return [...new Set(values)];
}

function storedErrorDetail(value: unknown): CommandErrorDetail | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return discordErrorDetail(JSON.parse(value), registrationSecrets([]));
  } catch {
    return null;
  }
}

export async function latestCommandRegistration(): Promise<CommandRegistration | null> {
  const row = await sql().one<{
    deploy_id: string;
    names: unknown;
    http_status: number | string;
    step: unknown;
    entry_point_handler: number | null;
    error_detail: unknown;
    registered_at: unknown;
  }>(
    `SELECT deploy_id, names, http_status, step, entry_point_handler, error_detail, registered_at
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
    error_detail: storedErrorDetail(row.error_detail),
  };
}

async function callDiscord(url: string, init: RequestInit, secrets: readonly string[]): Promise<DiscordResult> {
  const response = await fetch(url, init);
  const text = await response.text().catch(() => "");
  const slice = text.length > ERROR_BODY_MAX ? text.slice(0, ERROR_BODY_MAX) : text;
  let parsed: unknown = null;
  if (slice) {
    try {
      parsed = JSON.parse(slice);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) return { status: response.status, json: null, detail: discordErrorDetail(parsed, secrets) };
  return { status: response.status, json: parsed, detail: null };
}

async function clientCredentials(
  secret: string,
): Promise<{ status: number; accessToken?: string; detail: CommandErrorDetail | null }> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "applications.commands.update",
  });
  const basic = Buffer.from(`${DISCORD_APPLICATION_ID}:${secret}`).toString("base64");
  const result = await callDiscord(
    oauthTokenUrl(),
    {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    },
    registrationSecrets([secret, basic, `Basic ${basic}`]),
  );
  if (result.status < 200 || result.status >= 300) return { status: result.status, detail: result.detail };
  const parsed = result.json;
  const accessToken =
    parsed && typeof parsed === "object" && typeof (parsed as { access_token?: unknown }).access_token === "string"
      ? (parsed as { access_token: string }).access_token
      : "";
  return { status: result.status, accessToken: accessToken || undefined, detail: null };
}

function bearerHeaders(accessToken: string): HeadersInit {
  return {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
}

function handlerFrom(json: unknown): number | null {
  if (!Array.isArray(json)) return null;
  for (const command of json) {
    if (!command || typeof command !== "object") continue;
    const record = command as { type?: unknown; handler?: unknown };
    if (record.type === 4 && typeof record.handler === "number") return record.handler;
  }
  return null;
}

async function discoverEntryPoint(headers: HeadersInit, secrets: readonly string[]): Promise<EntryPointSeed | null> {
  try {
    const listed = await callDiscord(globalCommandsUrl(), { headers }, secrets);
    if (listed.status < 200 || listed.status >= 300) return null;
    return entryPointSeedFromList(listed.json);
  } catch {
    return null;
  }
}

/** Guild commands shadow global ones, so a leftover test-guild copy is removed. Failure here does not fail registration. */
async function clearGuildCommands(accessToken: string, guildId: string | undefined, secrets: readonly string[]): Promise<void> {
  if (!guildId || !GUILD_ID.test(guildId)) return;
  try {
    const result = await callDiscord(
      guildCommandsUrl(guildId),
      { method: "PUT", headers: bearerHeaders(accessToken), body: "[]" },
      secrets,
    );
    console.log(`command registration guild_cleanup ${result.status}`);
  } catch {
    console.log("command registration guild_cleanup 0");
  }
}

async function upsertEntryPoint(
  accessToken: string,
  secrets: readonly string[],
): Promise<{ status: number; handler: number | null; detail: CommandErrorDetail | null }> {
  const headers = bearerHeaders(accessToken);
  const listed = await callDiscord(globalCommandsUrl(), { headers }, secrets);
  if (listed.status < 200 || listed.status >= 300) {
    console.log(`command registration entry_point ${listed.status}: launch`);
    return { status: listed.status, handler: null, detail: listed.detail };
  }
  const entry = entryPointCommand(entryPointSeedFromList(listed.json));
  const saved = await callDiscord(
    entry.id ? `${globalCommandsUrl()}/${entry.id}` : globalCommandsUrl(),
    {
      method: entry.id ? "PATCH" : "POST",
      headers,
      body: JSON.stringify(entry.id ? { handler: ENTRY_POINT_APP_HANDLER } : entry),
    },
    secrets,
  );
  console.log(`command registration entry_point ${saved.status}: launch`);
  if (saved.status < 200 || saved.status >= 300) return { status: saved.status, handler: null, detail: saved.detail };
  const handler =
    saved.json && typeof saved.json === "object" && typeof (saved.json as { handler?: unknown }).handler === "number"
      ? (saved.json as { handler: number }).handler
      : null;
  return { status: saved.status, handler, detail: null };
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
  detail: CommandErrorDetail | null;
}): Promise<void> {
  const names = commandNames();
  await sql().all(
    `INSERT INTO command_registrations (
       deploy_id, names, http_status, step, entry_point_handler, complete, registered_at, error_detail
     ) VALUES ($1, $2::text[], $3, $4, $5, $6, $7, $8)
     ON CONFLICT (deploy_id) DO UPDATE SET
       names = EXCLUDED.names,
       http_status = EXCLUDED.http_status,
       step = EXCLUDED.step,
       entry_point_handler = EXCLUDED.entry_point_handler,
       complete = EXCLUDED.complete,
       registered_at = EXCLUDED.registered_at,
       error_detail = EXCLUDED.error_detail`,
    [
      input.deployId,
      names,
      input.status,
      input.step,
      input.handler,
      input.complete,
      input.at.toISOString(),
      input.detail ? JSON.stringify(input.detail) : null,
    ],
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
    let detail: CommandErrorDetail | null = null;
    try {
      const token = await clientCredentials(secret);
      if (!token.accessToken) {
        status = token.status;
        detail = token.detail;
      } else {
        const secrets = registrationSecrets([secret, token.accessToken, `Bearer ${token.accessToken}`]);
        const headers = bearerHeaders(token.accessToken);
        const seed = await discoverEntryPoint(headers, secrets);
        const put = await callDiscord(
          globalCommandsUrl(),
          { method: "PUT", headers, body: JSON.stringify(globalCommandPayload(seed)) },
          secrets,
        );
        status = put.status;
        step = "commands";
        if (!is2xx(status)) {
          detail = put.detail;
        } else {
          handler = handlerFrom(put.json);
          if (handler === ENTRY_POINT_APP_HANDLER) {
            console.log(`command registration entry_point ${status}: launch`);
            complete = true;
          } else {
            const entry = await upsertEntryPoint(token.accessToken, secrets);
            if (!is2xx(entry.status)) {
              status = entry.status;
              step = "entry_point";
              detail = entry.detail;
            } else {
              handler = entry.handler;
              complete = true;
            }
          }
          if (complete) await clearGuildCommands(token.accessToken, readers.guildId(), secrets);
        }
      }
    } catch {
      status = 0;
      detail = null;
    }
    await storeRegistration({ deployId, status, step, handler, complete, at: now, detail });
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
 * A failed attempt is retried at most once every five minutes until the global
 * command PUT succeeds and the entry-point handler is confirmed.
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
