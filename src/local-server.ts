import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { handleRequest } from "./api/router.ts";

export type LocalServer = {
  url: string;
  close: () => Promise<void>;
  idle: () => Promise<void>;
};

export function startLocalServer(port = 0): Promise<LocalServer> {
  const pending = new Set<Promise<unknown>>();
  const server = createServer(async (req, res) => {
    try {
      const request = await toWebRequest(req);
      const response = await handleRequest(request, {
        waitUntil(promise) {
          pending.add(promise);
          promise.finally(() => pending.delete(promise));
        },
      });
      await writeResponse(res, response);
    } catch (error) {
      console.error(error instanceof Error ? error.name : "error");
      res.statusCode = 500;
      res.end("internal");
    }
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const chosen = typeof address === "object" && address ? address.port : port;
      resolve({
        url: `http://127.0.0.1:${chosen}`,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
        idle: async () => {
          while (pending.size > 0) await Promise.all([...pending]);
        },
      });
    });
  });
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "127.0.0.1";
  const url = `http://${host}${req.url ?? "/"}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else if (value !== undefined) headers.set(key, value);
  }
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return new Request(url, { method, headers, body: Buffer.concat(chunks) });
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  res.end(Buffer.from(await response.arrayBuffer()));
}
