import { z } from "zod";
import { isCronAuthorized } from "@/lib/cron-auth";
import { runMonitors } from "@/lib/runner";

export const maxDuration = 120;

const Body = z.object({ ids: z.array(z.string().uuid()).max(50) });

export async function POST(request: Request) {
  if (!isCronAuthorized(request)) return new Response("Unauthorized", { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response("Bad request", { status: 400 });
  return Response.json({ results: await runMonitors(parsed.data.ids) });
}
