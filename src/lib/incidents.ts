import { and, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { checkResults, incidents, monitors, type Monitor, type Site } from "@/db/schema";
import { getCheck, type CheckResult } from "./checks";
import { appUrl, sendAlert, type Notifier } from "./notify";

/** Days before expiry at which a warning goes out. */
export const EXPIRY_STAGES = [30, 14, 7, 1];

/** Fast re-check after a failure, so a real outage is confirmed quickly even on long intervals. */
const CONFIRM_DELAY_SECONDS = 60;

const duration = (ms: number) => {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} minute(s)`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} hour(s) ${min % 60} minute(s)` : `${Math.floor(h / 24)} day(s)`;
};

/**
 * Records one check result and decides what follows from it:
 * - a failure only opens an incident after `failureThreshold` consecutive failures
 * - there is at most one open incident per monitor
 * - alerts go out when an incident opens and when it closes, not on every failed check
 */
export async function processResult(
  db: DB,
  monitor: Monitor,
  site: Site,
  result: CheckResult,
  notify: Notifier = sendAlert,
  now = new Date(),
): Promise<void> {
  const check = getCheck(monitor.type);
  const label = check?.label ?? monitor.type;
  const link = appUrl(`/sites/${site.id}`);
  const common = { siteId: site.id, monitorId: monitor.id, siteName: site.name, siteUrl: site.url, checkType: monitor.type, link };

  await db.insert(checkResults).values({
    monitorId: monitor.id,
    checkedAt: now,
    ok: result.ok,
    inconclusive: result.inconclusive ?? false,
    responseTimeMs: result.responseTimeMs,
    statusCode: result.statusCode,
    message: result.message.slice(0, 500),
    details: result.details,
  });

  if (result.inconclusive) {
    await db.update(monitors).set({ lastCheckedAt: now, lastMessage: result.message }).where(eq(monitors.id, monitor.id));
    return;
  }

  const [open] = await db
    .select()
    .from(incidents)
    .where(and(eq(incidents.monitorId, monitor.id), isNull(incidents.closedAt)))
    .limit(1);

  if (result.ok) {
    await db
      .update(monitors)
      .set({ status: "up", consecutiveFailures: 0, lastCheckedAt: now, lastMessage: result.message })
      .where(eq(monitors.id, monitor.id));
    if (open) {
      await db.update(incidents).set({ closedAt: now }).where(eq(incidents.id, open.id));
      await notify(db, {
        ...common,
        kind: "recovered",
        title: `${site.name} recovered (${label})`,
        body: `Back to normal after ${duration(now.getTime() - open.openedAt.getTime())}. ${result.message}`,
        dedupeKey: `incident:${open.id}:recovered`,
      });
    }
    // Staged expiry warnings. The key includes the expiry date, so a renewed
    // certificate or domain starts a fresh series.
    if (result.expiresAt) {
      const daysLeft = Math.floor((result.expiresAt.getTime() - now.getTime()) / 86_400_000);
      const stage = [...EXPIRY_STAGES].reverse().find((s) => daysLeft <= s);
      if (stage !== undefined) {
        await notify(db, {
          ...common,
          kind: "warning",
          title: `${site.name}: ${label.toLowerCase()} in ${daysLeft} day(s)`,
          body: `${result.message}. Renew it before ${result.expiresAt.toISOString().slice(0, 10)} to avoid downtime.`,
          dedupeKey: `expiry:${monitor.id}:${result.expiresAt.toISOString().slice(0, 10)}:${stage}`,
        });
      }
    }
    return;
  }

  const failures = monitor.consecutiveFailures + 1;
  const threshold = Number(monitor.config.failureThreshold ?? check?.failureThreshold ?? 2);
  const confirmed = failures >= threshold;
  const confirmAt = new Date(now.getTime() + CONFIRM_DELAY_SECONDS * 1000);
  await db
    .update(monitors)
    .set({
      consecutiveFailures: failures,
      lastCheckedAt: now,
      lastMessage: result.message,
      ...(confirmed ? { status: "down" } : monitor.nextRunAt > confirmAt ? { nextRunAt: confirmAt } : {}),
    })
    .where(eq(monitors.id, monitor.id));

  if (confirmed && !open) {
    const [incident] = await db
      .insert(incidents)
      .values({ monitorId: monitor.id, openedAt: now, cause: result.message.slice(0, 500) })
      .returning();
    await notify(db, {
      ...common,
      kind: "down",
      title: `${site.name} has a problem (${label})`,
      body: result.message,
      dedupeKey: `incident:${incident.id}:down`,
    });
  }
}
