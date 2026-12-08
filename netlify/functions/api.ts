import type { Config, Context } from "@netlify/functions";
import { handleRequest } from "../../src/api/router.ts";

export default async (request: Request, context: Context) => {
  const waitUntil = (promise: Promise<unknown>) => {
    const candidate = context as Context & { waitUntil?: (promise: Promise<unknown>) => void };
    if (typeof candidate.waitUntil === "function") candidate.waitUntil(promise);
  };
  return handleRequest(request, {
    waitUntil,
    deploy: {
      context: context.deploy.context,
      id: context.deploy.id,
    },
  });
};

export const config: Config = {
  path: "/api/*",
};
