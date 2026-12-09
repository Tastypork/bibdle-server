import { contentDirectory, contentImportHash, importDirectory, listCiphertext, missingRelation } from "../src/content/import.ts";
import { stagePortraitBlobs } from "../src/portraits.ts";
import { formatContentReport } from "../src/content/report.ts";
import { closePool, redactSecrets } from "../src/db.ts";
import { env } from "../src/env.ts";
import { ContentError, DbTlsRequiredError } from "../src/errors.ts";

const build = process.argv.includes("--build");
const dir = contentDirectory();
let code = 0;

try {
  if (build && !env("DATABASE_URL")) {
    console.log("DATABASE_URL is not set; skipping puzzle import.");
  } else {
    const files = await listCiphertext(dir);
    const key = env("BIBDLE_PUZZLE_KEY");
    if (!key) {
      console.log(
        "BIBDLE_PUZZLE_KEY is not set; skipping puzzle import. The committed ciphertext stays encrypted. /api/health reports that variable as unset.",
      );
    } else if (files.length === 0) {
      console.error("BIBDLE_PUZZLE_KEY is set but content/*.gz.age is missing.");
      code = 1;
    } else {
      const warnings = await importDirectory(dir, { hash: await contentImportHash(dir) });
      for (const warning of warnings) console.warn(warning);
      console.log("Imported puzzle content.");
    }
  }
  if (code === 0) await stagePortraitBlobs(dir);
} catch (error) {
  if (error instanceof DbTlsRequiredError) {
    console.log(redactSecrets("DATABASE_URL requires TLS; skipping puzzle import."));
    if (!build) code = 1;
  } else if (build && missingRelation(error)) {
    console.warn("Schema is not ready yet. Import will run on the first request after migrations.");
  } else {
    if (error instanceof ContentError) console.error(formatContentReport(error.problems));
    else console.error(redactSecrets(error instanceof Error ? error.message : "import failed"));
    code = 1;
  }
} finally {
  await closePool().catch(() => undefined);
}
process.exit(code);
