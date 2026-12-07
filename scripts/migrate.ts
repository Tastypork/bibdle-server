import { closePool, databaseUrl, redactSecrets, runMigrations } from "../src/db.ts";

let code = 0;
try {
  if (!databaseUrl()) {
    console.log("DATABASE_URL is not set; skipping migrations.");
  } else {
    await runMigrations();
    console.log("Migrations are up to date.");
  }
} catch (error) {
  console.error(redactSecrets(error instanceof Error ? error.message : "migration failed"));
  code = 1;
} finally {
  await closePool().catch(() => undefined);
}
process.exit(code);
