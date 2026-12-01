import { contentDirectory, importDirectory, listCiphertext, missingRelation } from "../src/content/import.ts";
import { env } from "../src/env.ts";
import { closePool } from "../src/db.ts";

const build = process.argv.includes("--build");
const dir = contentDirectory();

try {
  const files = await listCiphertext(dir);
  const key = env("BIBDLE_PUZZLE_KEY");
  if (!key) {
    console.log(
      "BIBDLE_PUZZLE_KEY is not set; skipping puzzle import. The committed ciphertext stays encrypted. /api/health reports that variable as unset.",
    );
    process.exit(0);
  }
  if (files.length === 0) {
    console.error("BIBDLE_PUZZLE_KEY is set but content/*.gz.age is missing.");
    process.exit(1);
  }
  const warnings = await importDirectory(dir);
  for (const warning of warnings) console.warn(warning);
  console.log("Imported puzzle content.");
} catch (error) {
  if (build && missingRelation(error)) {
    console.warn("Schema is not ready yet. Import will run on the first request after migrations.");
    process.exit(0);
  }
  console.error(error instanceof Error ? error.message : "import failed");
  process.exit(1);
} finally {
  await closePool().catch(() => undefined);
}
