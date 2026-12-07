import { closePool } from "../src/db.ts";
import { startLocalServer } from "../src/local-server.ts";

const port = Number(process.env.PORT ?? 8787);
const server = await startLocalServer(port);
console.log(`Bibdle API listening on ${server.url}`);

process.on("SIGINT", () => {
  void server.close().then(() => closePool());
});
