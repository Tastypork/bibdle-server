import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { env } from "./env.ts";
import { DbNotConfiguredError, DbTlsRequiredError } from "./errors.ts";

// Return SQL date columns as YYYY-MM-DD strings so Pacific days don't shift.
pg.types.setTypeParser(1082, (value) => value);

const POOL_MAX = 2;
const MIGRATION_LOCK = 84218422;
const IMPORT_LOCK = 84218421;
const COMMAND_LOCK = 84218423;

export function databaseUrl(): string | undefined {
  return env("DATABASE_URL");
}

/**
 * Neon transaction-mode pooler hosts end the endpoint id with `-pooler`.
 * Migrations need the direct host. The rest of the URL, including sslmode and
 * every other query parameter, stays as written. A host without `-pooler` is
 * returned unchanged.
 */
export function directDatabaseUrl(databaseUrl: string): string {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/?#]*)(.*)$/.exec(databaseUrl);
  if (!match) return databaseUrl;
  const scheme = match[1] ?? "";
  const authority = match[2] ?? "";
  const rest = match[3] ?? "";
  const at = authority.lastIndexOf("@");
  const userinfo = at === -1 ? "" : authority.slice(0, at + 1);
  const hostport = at === -1 ? authority : authority.slice(at + 1);
  let hostname = hostport;
  let port = "";
  if (hostname.startsWith("[")) {
    const end = hostname.indexOf("]");
    if (end === -1) return databaseUrl;
    port = hostname.slice(end + 1);
    hostname = hostname.slice(0, end + 1);
  } else {
    const colon = hostname.lastIndexOf(":");
    if (colon !== -1 && /^\d+$/.test(hostname.slice(colon + 1))) {
      port = hostname.slice(colon);
      hostname = hostname.slice(0, colon);
    }
  }
  if (!hostname.includes("-pooler")) return databaseUrl;
  return `${scheme}${userinfo}${hostname.replaceAll("-pooler", "")}${port}${rest}`;
}

function requireDatabaseUrl(): string {
  const url = databaseUrl();
  if (!url) throw new DbNotConfiguredError();
  return url;
}

function connectionHost(connectionString: string): string {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(connectionString);
  if (!match) return "";
  const authority = match[1] ?? "";
  const at = authority.lastIndexOf("@");
  const hostport = at === -1 ? authority : authority.slice(at + 1);
  if (hostport.startsWith("[")) {
    const end = hostport.indexOf("]");
    return end === -1 ? "" : hostport.slice(1, end);
  }
  const colon = hostport.lastIndexOf(":");
  if (colon !== -1 && /^\d+$/.test(hostport.slice(colon + 1))) return hostport.slice(0, colon);
  return hostport;
}

function isLocalDatabaseHost(host: string): boolean {
  const name = host.toLowerCase();
  return name === "localhost" || name === "127.0.0.1";
}

/** libpq sslmode, read from the URL only. */
function sslMode(connectionString: string): string | undefined {
  const query = connectionString.indexOf("?");
  if (query === -1) return undefined;
  for (const part of connectionString.slice(query + 1).split("&")) {
    const eq = part.indexOf("=");
    const name = decodeURIComponent(eq === -1 ? part : part.slice(0, eq));
    if (name !== "sslmode") continue;
    return decodeURIComponent(eq === -1 ? "" : part.slice(eq + 1));
  }
  return undefined;
}

function withoutSslMode(connectionString: string): string {
  const query = connectionString.indexOf("?");
  if (query === -1) return connectionString;
  const kept = connectionString
    .slice(query + 1)
    .split("&")
    .filter((part) => {
      const eq = part.indexOf("=");
      const name = decodeURIComponent(eq === -1 ? part : part.slice(0, eq));
      return name !== "sslmode";
    });
  return kept.length === 0 ? connectionString.slice(0, query) : `${connectionString.slice(0, query)}?${kept.join("&")}`;
}

const VERIFIED_SSL_MODES = new Set(["require", "prefer", "verify-ca", "verify-full"]);

/**
 * pg settings for one connection string. Remote hosts must use a verifying
 * sslmode. Localhost without sslmode stays cleartext for local Postgres.
 * This never opens a connection and never includes the URL in an error.
 */
export function postgresConfig(connectionString: string): pg.PoolConfig {
  const mode = sslMode(connectionString);
  const local = isLocalDatabaseHost(connectionHost(connectionString));
  const config: pg.PoolConfig = {
    connectionString: mode ? withoutSslMode(connectionString) : connectionString,
    connectionTimeoutMillis: 10_000,
  };
  if (local && (mode === undefined || mode === "disable")) {
    if (mode === "disable") config.ssl = false;
    return config;
  }
  if (local && mode === "no-verify") {
    config.ssl = { rejectUnauthorized: false };
    return config;
  }
  if (VERIFIED_SSL_MODES.has(mode ?? "")) {
    config.ssl = { rejectUnauthorized: true };
    return config;
  }
  throw new DbTlsRequiredError();
}

function openPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    ...postgresConfig(connectionString),
    max: POOL_MAX,
    idleTimeoutMillis: 1_000,
    allowExitOnIdle: true,
  });
  pool.on("error", () => {
    // Idle client errors can include the host. Do not log them.
  });
  return pool;
}

function openClient(connectionString: string): pg.Client {
  const client = new pg.Client(postgresConfig(connectionString));
  client.on("error", () => {
    // Do not log. The message can include the host.
  });
  return client;
}

let cached: pg.Pool | undefined;
let pendingMigrations: Promise<void> | undefined;

export function pool(): pg.Pool {
  if (!cached) cached = openPool(requireDatabaseUrl());
  return cached;
}

export async function closePool(): Promise<void> {
  pendingMigrations = undefined;
  const current = cached;
  cached = undefined;
  if (current) await current.end();
}

export type Sql = {
  all<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T | undefined>;
};

function wrap(queryable: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }): Sql {
  return {
    async all<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await queryable.query(text, params);
      return result.rows as T[];
    },
    async one<T>(text: string, params: unknown[] = []): Promise<T | undefined> {
      const rows = await this.all<T>(text, params);
      return rows[0];
    },
  };
}

export function sql(): Sql {
  return {
    async all<T>(text: string, params: unknown[] = []): Promise<T[]> {
      await ensureMigrated();
      const result = await pool().query(text, params);
      return result.rows as T[];
    },
    async one<T>(text: string, params: unknown[] = []): Promise<T | undefined> {
      const rows = await this.all<T>(text, params);
      return rows[0];
    },
  };
}

export async function tx<T>(fn: (db: Sql) => Promise<T>): Promise<T> {
  await ensureMigrated();
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(wrap(client));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The original error is the one that matters.
    }
    throw error;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: string }).code === "23505";
}

async function withAdvisoryLock<T>(lock: number, fn: () => Promise<T>): Promise<T> {
  await ensureMigrated();
  // The runtime pool may be Neon's transaction-mode pooler, which does not
  // keep a session advisory lock. Hold this lock on the direct connection.
  const client = openClient(directDatabaseUrl(requireDatabaseUrl()));
  try {
    await client.connect();
    await client.query("SELECT pg_advisory_lock($1)", [lock]);
    return await fn();
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [lock]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

export function withImportLock<T>(fn: () => Promise<T>): Promise<T> {
  return withAdvisoryLock(IMPORT_LOCK, fn);
}

export function withCommandLock<T>(fn: () => Promise<T>): Promise<T> {
  return withAdvisoryLock(COMMAND_LOCK, fn);
}

async function migrationDirectory(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve("db/migrations"),
    path.resolve(here, "../db/migrations"),
    path.resolve(here, "../../db/migrations"),
  ];
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory()) return candidate;
    } catch {
      // Try the next place the files can land (repo root, or the function bundle).
    }
  }
  throw new Error("db/migrations is not available");
}

async function migrationFiles(): Promise<{ id: string; path: string }[]> {
  const root = await migrationDirectory();
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => ({ id: entry.name.slice(0, -4), path: path.join(root, entry.name) }));
}

export async function runMigrations(): Promise<void> {
  const client = openClient(directDatabaseUrl(requireDatabaseUrl()));
  try {
    await client.connect();
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    try {
      await client.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           id text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      for (const file of await migrationFiles()) {
        if (!/^[A-Za-z0-9._-]+$/.test(file.id)) throw new Error("Invalid migration name");
        const existing = await client.query("SELECT 1 FROM schema_migrations WHERE id = $1", [file.id]);
        if ((existing.rowCount ?? 0) > 0) continue;
        const body = await readFile(file.path, "utf8");
        await client.query(`BEGIN;\n${body}\nINSERT INTO schema_migrations (id) VALUES ('${file.id}');\nCOMMIT;`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => undefined);
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Apply pending migrations once per process. Concurrent callers share one attempt. */
export function ensureMigrated(): Promise<void> {
  if (!databaseUrl()) return Promise.reject(new DbNotConfiguredError());
  if (!pendingMigrations) {
    pendingMigrations = runMigrations().catch((error: unknown) => {
      pendingMigrations = undefined;
      throw error;
    });
  }
  return pendingMigrations;
}

/** Strip a database URL, its user, its password, and its host before anything is logged. */
export function redactSecrets(text: string): string {
  let out = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://redacted");
  const url = databaseUrl();
  if (!url) return out;
  out = out.split(url).join("postgres://redacted");
  try {
    const parsed = new URL(url);
    const pieces = [parsed.password, parsed.username, parsed.host, parsed.hostname];
    for (const piece of pieces) {
      if (!piece || piece.length < 3) continue;
      let decoded = piece;
      try {
        decoded = decodeURIComponent(piece);
      } catch {
        decoded = piece;
      }
      out = out.split(decoded).join("redacted");
      if (decoded !== piece) out = out.split(piece).join("redacted");
    }
  } catch {
    return out;
  }
  return out;
}

export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
}
