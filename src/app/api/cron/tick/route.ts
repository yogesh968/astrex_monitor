import { getDb } from "@/db";
import { isCronAuthorized } from "@/lib/cron-auth";
import { claimDueMonitors, runMonitors } from "@/lib/runner";

export const maxDuration = 150;

// Browser and Lighthouse checks are heavy, so they get an invocation to themselves.
const BATCH_SIZE: Record<string, number> = { page: 1, performance: 2 };
const DEFAULT_BATCH = 10;

function batches(due: { id: string; type: string }[]): string[][] {
  const byType = new Map<string, string[]>();
  for (const m of due) byType.set(m.type, [...(byType.get(m.type) ?? []), m.id]);
  const out: string[][] = [];
  for (const [type, ids] of byType) {
    const size = BATCH_SIZE[type] ?? DEFAULT_BATCH;
    for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  }
  return out;
}

export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return new Response("Unauthorized", { status: 401 });
  const db = await getDb();
  const due = await claimDueMonitors(db);
  const origin = new URL(request.url).origin;

  const outcomes = await Promise.all(
    batches(due).map(async (ids) => {
      try {
        const res = await fetch(`${origin}/api/checks/run`, {
          method: "POST",
          headers: { authorization: request.headers.get("authorization")!, "content-type": "application/json" },
          body: JSON.stringify({ ids }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return "dispatched";
      } catch {
        // The monitors are already claimed, so run them here rather than lose a cycle.
        await runMonitors(ids);
        return "ran-inline";
      }
    }),
  );

  // Dead man's switch: an external service alerts us if these pings stop arriving.
  if (process.env.HEARTBEAT_URL) {
    await fetch(process.env.HEARTBEAT_URL, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  }
  return Response.json({ due: due.length, batches: outcomes.length, inline: outcomes.filter((o) => o === "ran-inline").length });
}
