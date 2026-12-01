import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { closePool, pool } from "../src/db.ts";
import { env } from "../src/env.ts";

const url = env("NETLIFY_DB_URL") ?? "";
const host = (() => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
})();
if (host !== "localhost" && host !== "127.0.0.1" && env("BIBDLE_ALLOW_REMOTE_MIGRATE") !== "1") {
  console.error("Refusing to apply migrations outside localhost. Netlify applies them on deploy.");
  process.exit(1);
}

const root = path.resolve("netlify/database/migrations");
const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
try {
  for (const entry of entries) {
    const file = entry.isDirectory() ? path.join(root, entry.name, "migration.sql") : path.join(root, entry.name);
    if (!file.endsWith(".sql")) continue;
    await pool().query(await readFile(file, "utf8"));
    console.log(`applied ${path.relative(root, file)}`);
  }
} finally {
  await closePool();
}
