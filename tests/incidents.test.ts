import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalDb, type DB } from "@/db";
import { alertChannels, checkResults, incidents, monitors, notifications, organizations, siteAlertChannels, sites, type Monitor, type Site } from "@/db/schema";
import { encrypt } from "@/lib/crypto";
import { processResult } from "@/lib/incidents";
import { sendAlert, type Alert } from "@/lib/notify";
import { claimDueMonitors } from "@/lib/runner";

let db: DB;
let site: Site;
let sent: Alert[];
const notify = async (_db: DB, alert: Alert) => void sent.push(alert);

async function makeMonitor(type = "uptime"): Promise<Monitor> {
  const [m] = await db.insert(monitors).values({ siteId: site.id, type, intervalSeconds: 300 }).returning();
  return m;
}
const reload = async (m: Monitor) => (await db.select().from(monitors).where(eq(monitors.id, m.id)))[0];
const fail = { ok: false, message: "Returned HTTP 500" };
const pass = { ok: true, message: "HTTP 200 in 80 ms" };

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret";
  db = await createLocalDb();
  const [org] = await db.insert(organizations).values({ name: "Test" }).returning();
  [site] = await db.insert(sites).values({ organizationId: org.id, name: "Shop", url: "https://shop.example", statusPageSlug: "shop" }).returning();
});

beforeEach(async () => {
  sent = [];
  await db.delete(monitors);
});

describe("incident engine", () => {
  it("does not alert on a single failure", async () => {
    const m = await makeMonitor();
    await processResult(db, m, site, fail, notify);
    const after = await reload(m);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.status).not.toBe("down");
    expect(await db.select().from(incidents)).toHaveLength(0);
    expect(sent).toHaveLength(0);
    // ...but schedules a quick confirmation check.
    expect(after.nextRunAt.getTime()).toBeLessThanOrEqual(Date.now() + 61_000);
  });

  it("opens one incident after two failures and alerts once", async () => {
    let m = await makeMonitor();
    for (let i = 0; i < 4; i++) {
      await processResult(db, m, site, fail, notify);
      m = await reload(m);
    }
    expect(m.status).toBe("down");
    expect(await db.select().from(incidents)).toHaveLength(1);
    expect(sent.map((a) => a.kind)).toEqual(["down"]);
  });

  it("closes the incident and alerts on recovery", async () => {
    let m = await makeMonitor();
    for (const r of [fail, fail, pass, pass]) {
      await processResult(db, m, site, r, notify);
      m = await reload(m);
    }
    const [incident] = await db.select().from(incidents);
    expect(incident.closedAt).toBeInstanceOf(Date);
    expect(m).toMatchObject({ status: "up", consecutiveFailures: 0 });
    expect(sent.map((a) => a.kind)).toEqual(["down", "recovered"]);
  });

  it("a success between failures resets the count", async () => {
    let m = await makeMonitor();
    for (const r of [fail, pass, fail]) {
      await processResult(db, m, site, r, notify);
      m = await reload(m);
    }
    expect(await db.select().from(incidents)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("inconclusive results are recorded but change nothing", async () => {
    let m = await makeMonitor("performance");
    await processResult(db, m, site, { ok: true, inconclusive: true, message: "API down" }, notify);
    m = await reload(m);
    expect(m.status).toBe("unknown");
    expect(await db.select().from(checkResults).where(eq(checkResults.monitorId, m.id))).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("sends an expiry warning at each stage", async () => {
    const m = await makeMonitor("ssl");
    const now = new Date("2026-01-01T00:00:00Z");
    const inDays = (d: number) => ({ ok: true, message: "valid", expiresAt: new Date(now.getTime() + d * 86_400_000 + 3_600_000) });
    await processResult(db, m, site, inDays(60), notify, now);
    expect(sent).toHaveLength(0);
    await processResult(db, m, site, inDays(25), notify, now);
    await processResult(db, m, site, inDays(10), notify, now);
    expect(sent.map((a) => a.kind)).toEqual(["warning", "warning"]);
    expect(new Set(sent.map((a) => a.dedupeKey)).size).toBe(2);
    expect(sent[0].dedupeKey).toMatch(/:30$/);
    expect(sent[1].dedupeKey).toMatch(/:14$/);
  });
});

describe("alert delivery", () => {
  it("sends each alert once per channel and logs failures", async () => {
    const m = await makeMonitor();
    const [channel] = await db
      .insert(alertChannels)
      .values({ organizationId: site.organizationId, type: "email", name: "Ops", targetEncrypted: encrypt("ops@example.com") })
      .returning();
    await db.insert(siteAlertChannels).values({ siteId: site.id, channelId: channel.id });
    const alert: Alert = { siteId: site.id, monitorId: m.id, kind: "down", title: "t", body: "b", siteName: site.name, siteUrl: site.url, dedupeKey: "k1" };
    delete process.env.RESEND_API_KEY; // email is not configured, so delivery fails and is logged
    await sendAlert(db, alert);
    await sendAlert(db, alert);
    const log = await db.select().from(notifications);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ ok: false, kind: "down" });
    expect(log[0].error).toMatch(/not configured/);
  });
});

describe("scheduler", () => {
  it("claims only due, enabled monitors and moves them forward", async () => {
    const due = await makeMonitor("uptime");
    const [later] = await db.insert(monitors).values({ siteId: site.id, type: "ssl", intervalSeconds: 300, nextRunAt: new Date(Date.now() + 600_000) }).returning();
    const [off] = await db.insert(monitors).values({ siteId: site.id, type: "page", intervalSeconds: 300, enabled: false }).returning();
    const now = new Date();
    const claimed = await claimDueMonitors(db, 50, now);
    expect(claimed.map((c) => c.id)).toEqual([due.id]);
    expect((await reload(due)).nextRunAt.getTime()).toBe(now.getTime() + 300_000);
    expect(await claimDueMonitors(db, 50, now)).toHaveLength(0);
    void later; void off;
  });
});
