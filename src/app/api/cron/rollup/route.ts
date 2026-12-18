import { getDb } from "@/db";
import { isCronAuthorized } from "@/lib/cron-auth";
import { rollupAndClean } from "@/lib/stats";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return new Response("Unauthorized", { status: 401 });
  return Response.json(await rollupAndClean(await getDb()));
}
