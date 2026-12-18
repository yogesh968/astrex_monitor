import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { checkResults, dailyRollups } from "@/db/schema";

export const RAW_RETENTION_DAYS = 30;
const DAY = 86_400_000;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export interface UptimeStat {
  total: number;
  ok: number;
  avgMs: number | null;
  /** null when there is no data yet */
  pct: number | null;
}

const pct = (ok: number, total: number) => (total ? (ok / total) * 100 : null);

/** Uptime per monitor from raw results since a point in time. */
export async function uptimeSince(db: DB, monitorIds: string[], since: Date): Promise<Map<string, UptimeStat>> {
  const out = new Map<string, UptimeStat>();
  if (!monitorIds.length) return out;
  const rows = await db
    .select({
      monitorId: checkResults.monitorId,
      total: sql<number>`count(*)::int`,
      ok: sql<number>`(count(*) filter (where ${checkResults.ok}))::int`,
      avgMs: sql<number | null>`round(avg(${checkResults.responseTimeMs}) filter (where ${checkResults.ok}))::int`,
    })
    .from(checkResults)
    .where(and(inArray(checkResults.monitorId, monitorIds), gte(checkResults.checkedAt, since), eq(checkResults.inconclusive, false)))
    .groupBy(checkResults.monitorId);
  for (const r of rows) out.set(r.monitorId, { total: r.total, ok: r.ok, avgMs: r.avgMs, pct: pct(r.ok, r.total) });
  return out;
}

async function rawDaily(db: DB, since: Date, monitorId?: string) {
  const day = sql<string>`to_char(${checkResults.checkedAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  return db
    .select({
      monitorId: checkResults.monitorId,
      day,
      total: sql<number>`count(*)::int`,
      okCount: sql<number>`(count(*) filter (where ${checkResults.ok}))::int`,
      avgResponseMs: sql<number | null>`round(avg(${checkResults.responseTimeMs}) filter (where ${checkResults.ok}))::int`,
    })
    .from(checkResults)
    .where(
      and(
        gte(checkResults.checkedAt, since),
        eq(checkResults.inconclusive, false),
        monitorId ? eq(checkResults.monitorId, monitorId) : undefined,
      ),
    )
    .groupBy(checkResults.monitorId, day);
}

/** Summarises recent days into daily_rollups and deletes raw results past retention. Safe to run repeatedly. */
export async function rollupAndClean(db: DB, now = new Date()) {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 7 * DAY);
  const rows = await rawDaily(db, since);
  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(dailyRollups)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [dailyRollups.monitorId, dailyRollups.day],
        set: { total: sql`excluded.total`, okCount: sql`excluded.ok_count`, avgResponseMs: sql`excluded.avg_response_ms` },
      });
  }
  const deleted = await db
    .delete(checkResults)
    .where(lt(checkResults.checkedAt, new Date(now.getTime() - RAW_RETENTION_DAYS * DAY)))
    .returning({ id: checkResults.id });
  return { rolledUp: rows.length, deleted: deleted.length };
}

export interface DayBar {
  day: string;
  pct: number | null;
}

/** One entry per day, oldest first, for the uptime bars. Recent days come from raw data so they are always current. */
export async function dailySeries(db: DB, monitorId: string, days = 90, now = new Date()): Promise<DayBar[]> {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = new Date(today - (days - 1) * DAY);
  const map = new Map<string, number | null>();
  const rollups = await db
    .select()
    .from(dailyRollups)
    .where(and(eq(dailyRollups.monitorId, monitorId), gte(dailyRollups.day, dayKey(start))));
  for (const r of rollups) map.set(r.day, pct(r.okCount, r.total));
  for (const r of await rawDaily(db, new Date(today - 2 * DAY), monitorId)) map.set(r.day, pct(r.okCount, r.total));
  return Array.from({ length: days }, (_, i) => {
    const day = dayKey(new Date(start.getTime() + i * DAY));
    return { day, pct: map.get(day) ?? null };
  });
}

export function overallPct(bars: DayBar[]): number | null {
  const known = bars.filter((b) => b.pct !== null);
  return known.length ? known.reduce((s, b) => s + b.pct!, 0) / known.length : null;
}

/** Request-time clock helpers, kept out of components so rendering code stays pure. */
export const currentTime = () => Date.now();
export const since = (ms: number) => new Date(Date.now() - ms);
