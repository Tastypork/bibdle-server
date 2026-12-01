import type { Config } from "@netlify/functions";
import { runScheduledCloseOut } from "../../src/game/closeout.ts";

export default async () => {
  const result = await runScheduledCloseOut(new Date());
  return Response.json(result);
};

export const config: Config = {
  schedule: "0 7,8 * * *",
};
