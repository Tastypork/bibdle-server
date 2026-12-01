import pg from "pg";
import { getDatabase, type DatabaseConnection } from "@netlify/database";

// Return SQL date columns as YYYY-MM-DD strings so Pacific days don't shift.
pg.types.setTypeParser(1082, (value) => value);

let cached: DatabaseConnection | undefined;

export function connection(): DatabaseConnection {
  if (!cached) cached = getDatabase();
  return cached;
}

export function pool(): pg.Pool {
  return connection().pool as pg.Pool;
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
  return wrap(pool());
}

export async function tx<T>(fn: (db: Sql) => Promise<T>): Promise<T> {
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

export async function withImportLock<T>(fn: () => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [84218421]);
    return await fn();
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [84218421]);
    } finally {
      client.release();
    }
  }
}

export async function closePool(): Promise<void> {
  if (!cached) return;
  await cached.pool.end();
  cached = undefined;
}

export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
}
