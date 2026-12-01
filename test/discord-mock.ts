import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type DiscordMock = {
  url: string;
  followUps: unknown[];
  messages: string[];
  close: () => Promise<void>;
};

export function startDiscordMock(): Promise<DiscordMock> {
  const followUps: unknown[] = [];
  const messages: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const raw = await readBody(req);
    const text = raw.toString("utf8");
    const auth = req.headers.authorization ?? "";
    if (url.pathname.endsWith("/oauth2/token") && req.method === "POST") {
      const code = new URLSearchParams(text).get("code");
      if (code === "good-code") return send(res, 200, { access_token: "token-user-1", expires_in: 3600, token_type: "Bearer" });
      if (code === "stranger-code") return send(res, 200, { access_token: "token-stranger", expires_in: 3600, token_type: "Bearer" });
      return send(res, 400, { error: "invalid_grant" });
    }
    if (url.pathname.endsWith("/users/@me") && req.method === "GET") {
      if (auth === "Bearer token-user-1") {
        return send(res, 200, { id: "user-1", username: "ada", global_name: "Ada Player", avatar: null });
      }
      if (auth === "Bearer token-stranger") {
        return send(res, 200, { id: "user-2", username: "stranger", global_name: "Stranger", avatar: null });
      }
      return send(res, 401, { message: "unauthorized" });
    }
    const member = url.pathname.match(/\/users\/@me\/guilds\/([^/]+)\/member$/);
    if (member && req.method === "GET") {
      if (auth === "Bearer token-user-1" && member[1] === "111") return send(res, 200, { nick: "Ada Player", roles: [] });
      return send(res, 404, { message: "unknown guild" });
    }
    if (url.pathname.includes("/messages/@original") && req.method === "PATCH") {
      followUps.push(JSON.parse(text) as unknown);
      return send(res, 200, { id: "follow-up" });
    }
    if (/\/channels\/[^/]+\/messages$/.test(url.pathname) && req.method === "POST") {
      messages.push(text);
      return send(res, 200, { id: `msg-${messages.length}` });
    }
    if (/\/channels\/[^/]+\/messages\/[^/]+$/.test(url.pathname) && req.method === "PATCH") {
      messages.push(text);
      const id = url.pathname.split("/").pop();
      return send(res, 200, { id });
    }
    send(res, 404, { message: "not found" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/api/v10`,
        followUps,
        messages,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
