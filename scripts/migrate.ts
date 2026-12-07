import { closePool, databaseUrl, redactSecrets, runMigrations } from "../src/db.ts";
import { DbTlsRequiredError } from "../src/errors.ts";

let code = 0;
try {
  if (!databaseUrl()) {
    console.log("DATABASE_URL is not set; skipping migrations.");
  } else {
    await runMigrations();
    console.log("Migrations are up to date.");
  }
} catch (error) {
  if (error instanceof DbTlsRequiredError) {
    console.log(redactSecrets("DATABASE_URL requires TLS; skipping migrations."));
  } else {
    console.error(redactSecrets(error instanceof Error ? error.message : "migration failed"));
    code = 1;
  }
} finally {
  await closePool().catch(() => undefined);
}
process.exit(code);
