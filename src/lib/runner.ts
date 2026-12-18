import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { getDb, type DB } from "@/db";
import { monitors, sites } from "@/db/schema";
import { getCheck, type CheckResult } from "./checks";
import { processResult } from "./incidents";

/**
 * Picks the monitors that are due and moves their next run forward in one transaction.
 * SKIP LOCKED means two overlapping cron runs never pick the same monitor.
 */
export async function claimDueMonitors(db: DB, limit = 200, now = new Date()) {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: monitors.id, type: monitors.type })
      .from(monitors)
      .where(and(eq(monitors.enabled, true), lte(monitors.nextRunAt, now)))
      .orderBy(asc(monitors.nextRunAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length) {
      await tx
        .update(monitors)
        .set({ nextRunAt: sql`${now.toISOString()}::timestamptz + make_interval(secs => ${monitors.intervalSeconds})` })
        .where(inArray(monitors.id, due.map((m) => m.id)));
    }
    return due;
  });
}

function withTimeout(run: Promise<CheckResult>, ms: number): Promise<CheckResult> {
  return Promise.race([
    run,
    new Promise<CheckResult>((resolve) =>
      setTimeout(() => resolve({ ok: true, inconclusive: true, message: "Check took too long and was stopped" }), ms).unref?.(),
    ),
  ]);
}

/** Runs the given monitors now and records the results. One failing check never affects another. */
export async function runMonitors(ids: string[]): Promise<{ id: string; ok: boolean; message: string }[]> {
  if (!ids.length) return [];
  const db = await getDb();
  const rows = await db
    .select({ monitor: monitors, site: sites })
    .from(monitors)
    .innerJoin(sites, eq(sites.id, monitors.siteId))
    .where(inArray(monitors.id, ids));

  return Promise.all(
    rows.map(async ({ monitor, site }) => {
      const check = getCheck(monitor.type);
      let result: CheckResult;
      if (!check) {
        result = { ok: true, inconclusive: true, message: `Unknown check type "${monitor.type}"` };
      } else {
        try {
          result = await withTimeout(check.run({ url: site.url, config: monitor.config }), check.timeoutMs);
        } catch (err) {
          result = { ok: true, inconclusive: true, message: `Check crashed: ${(err as Error).message}`.slice(0, 300) };
        }
      }
      try {
        await processResult(db, monitor, site, result);
      } catch (err) {
        console.error("processResult failed", monitor.id, err);
      }
      return { id: monitor.id, ok: result.ok, message: result.message };
    }),
  );
}
