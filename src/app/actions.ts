"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser, signIn, signOut } from "@/auth";
import { getDb, type DB } from "@/db";
import { alertChannels, monitors, notifications, siteAlertChannels, sites } from "@/db/schema";
import { getCheck } from "@/lib/checks";
import { decrypt, encrypt } from "@/lib/crypto";
import { CHANNEL_TYPES, sendToChannel, validateTarget } from "@/lib/notify/senders";
import { runMonitors } from "@/lib/runner";
import { createSite, getOrgId, normalizeUrl } from "@/lib/sites";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const back = (path: string, kind: "error" | "notice", message: string): never =>
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);

async function context() {
  await requireUser();
  const db = await getDb();
  return { db, orgId: await getOrgId(db) };
}

/** Every mutation checks that the row belongs to the caller's organization. */
async function ownedSite(db: DB, orgId: string, siteId: string) {
  const [site] = await db.select().from(sites).where(and(eq(sites.id, siteId), eq(sites.organizationId, orgId)));
  if (!site) redirect("/");
  return site;
}

// ---------- Sign in / out ----------

export async function signInAction(form: FormData) {
  const url: string = await signIn("resend", { email: str(form, "email").toLowerCase(), redirectTo: "/", redirect: false });
  const error = new URL(url, "http://localhost").searchParams.get("error");
  redirect(error ? `/login?error=${encodeURIComponent(error)}` : "/login?sent=1");
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}

// ---------- Sites ----------

/** One site per line: "example.com" or "Name, https://example.com". Also handles a pasted CSV. */
export async function addSitesAction(form: FormData) {
  const { db, orgId } = await context();
  const lines = str(form, "sites").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 200);
  if (!lines.length) back("/", "error", "Enter at least one website address");
  const existing = new Set((await db.select({ url: sites.url }).from(sites).where(eq(sites.organizationId, orgId))).map((s) => s.url));
  const problems: string[] = [];
  let added = 0;
  let firstId: string | undefined;
  for (const line of lines) {
    const parts = line.split(",").map((p) => p.trim());
    const url = parts.length > 1 ? parts[parts.length - 1] : parts[0];
    const name = parts.length > 1 ? parts.slice(0, -1).join(", ") : undefined;
    if (/^(name|url|website)$/i.test(url)) continue; // CSV header row
    try {
      const normalized = await normalizeUrl(url);
      if (existing.has(normalized)) {
        problems.push(`${url}: already monitored`);
        continue;
      }
      const site = await createSite(db, orgId, { name, url: normalized });
      existing.add(normalized);
      firstId ??= site.id;
      added++;
    } catch (err) {
      problems.push(`${url}: ${(err as Error).message}`);
    }
  }
  revalidatePath("/");
  if (added === 1 && !problems.length) redirect(`/sites/${firstId}?notice=${encodeURIComponent("Site added. The first checks run within a minute.")}`);
  if (problems.length) back("/", "error", `${added} added. Skipped: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` and ${problems.length - 5} more` : ""}`);
  back("/", "notice", `${added} sites added. The first checks run within a minute.`);
}

export async function updateSiteAction(siteId: string, form: FormData) {
  const { db, orgId } = await context();
  const site = await ownedSite(db, orgId, siteId);
  const path = `/sites/${siteId}`;
  let url = site.url;
  try {
    url = await normalizeUrl(str(form, "url"));
  } catch (err) {
    back(path, "error", (err as Error).message);
  }
  await db
    .update(sites)
    .set({ name: str(form, "name") || site.name, url, statusPagePublic: form.get("statusPagePublic") === "on" })
    .where(eq(sites.id, siteId));
  // A changed address is re-checked straight away rather than at the next scheduled time.
  if (url !== site.url) await db.update(monitors).set({ nextRunAt: new Date() }).where(eq(monitors.siteId, siteId));
  const keyword = str(form, "keyword");
  const [uptime] = await db.select().from(monitors).where(and(eq(monitors.siteId, siteId), eq(monitors.type, "uptime")));
  if (uptime) {
    const { keyword: _old, ...rest } = uptime.config;
    void _old;
    await db.update(monitors).set({ config: keyword ? { ...rest, keyword } : rest }).where(eq(monitors.id, uptime.id));
  }
  revalidatePath(path);
  back(path, "notice", "Settings saved");
}

export async function deleteSiteAction(siteId: string) {
  const { db, orgId } = await context();
  await ownedSite(db, orgId, siteId);
  await db.delete(sites).where(eq(sites.id, siteId));
  revalidatePath("/");
  back("/", "notice", "Site removed");
}

export async function updateMonitorAction(siteId: string, monitorId: string, form: FormData) {
  const { db, orgId } = await context();
  await ownedSite(db, orgId, siteId);
  const [monitor] = await db.select().from(monitors).where(and(eq(monitors.id, monitorId), eq(monitors.siteId, siteId)));
  if (!monitor) redirect(`/sites/${siteId}`);
  const interval = Math.min(Math.max(Number(str(form, "intervalSeconds")) || monitor.intervalSeconds, 60), 7 * 86_400);
  const enabled = form.get("enabled") === "on";
  await db
    .update(monitors)
    .set({
      intervalSeconds: interval,
      enabled,
      // Re-enabling or changing the interval takes effect on the next tick.
      nextRunAt: new Date(),
      ...(enabled ? {} : { status: "unknown", consecutiveFailures: 0 }),
    })
    .where(eq(monitors.id, monitorId));
  revalidatePath(`/sites/${siteId}`);
}

export async function runNowAction(siteId: string) {
  const { db, orgId } = await context();
  await ownedSite(db, orgId, siteId);
  const rows = await db.select().from(monitors).where(and(eq(monitors.siteId, siteId), eq(monitors.enabled, true)));
  // The quick checks run right away; browser and PageSpeed checks are queued for the next tick.
  const quick = rows.filter((m) => (getCheck(m.type)?.timeoutMs ?? 0) <= 45_000);
  const slow = rows.filter((m) => !quick.includes(m));
  if (slow.length) await db.update(monitors).set({ nextRunAt: new Date() }).where(inArray(monitors.id, slow.map((m) => m.id)));
  await runMonitors(quick.map((m) => m.id));
  revalidatePath(`/sites/${siteId}`);
  back(`/sites/${siteId}`, "notice", slow.length ? "Checks finished. Page health and performance are queued and update within a few minutes." : "Checks finished");
}

export async function setSiteChannelsAction(siteId: string, form: FormData) {
  const { db, orgId } = await context();
  await ownedSite(db, orgId, siteId);
  const wanted = form.getAll("channel").map(String);
  const valid = wanted.length
    ? await db.select({ id: alertChannels.id }).from(alertChannels).where(and(eq(alertChannels.organizationId, orgId), inArray(alertChannels.id, wanted)))
    : [];
  await db.delete(siteAlertChannels).where(eq(siteAlertChannels.siteId, siteId));
  if (valid.length) await db.insert(siteAlertChannels).values(valid.map((c) => ({ siteId, channelId: c.id })));
  revalidatePath(`/sites/${siteId}`);
  back(`/sites/${siteId}`, "notice", "Alert channels saved");
}

// ---------- Alert channels ----------

export async function addChannelAction(form: FormData) {
  const { db, orgId } = await context();
  const type = str(form, "type");
  const target = str(form, "target");
  if (!(CHANNEL_TYPES as readonly string[]).includes(type)) back("/channels", "error", "Choose a channel type");
  const problem = validateTarget(type, target);
  if (problem) back("/channels", "error", problem);
  const [channel] = await db
    .insert(alertChannels)
    .values({ organizationId: orgId, type, name: str(form, "name") || type, targetEncrypted: encrypt(target) })
    .returning();
  // A new channel covers every existing site by default.
  const all = await db.select({ id: sites.id }).from(sites).where(eq(sites.organizationId, orgId));
  if (all.length) await db.insert(siteAlertChannels).values(all.map((s) => ({ siteId: s.id, channelId: channel.id })));
  revalidatePath("/channels");
  back("/channels", "notice", "Channel added and linked to all sites. Send a test to confirm it works.");
}

export async function deleteChannelAction(channelId: string) {
  const { db, orgId } = await context();
  await db.delete(alertChannels).where(and(eq(alertChannels.id, channelId), eq(alertChannels.organizationId, orgId)));
  revalidatePath("/channels");
}

export async function testChannelAction(channelId: string) {
  const { db, orgId } = await context();
  const [channel] = await db.select().from(alertChannels).where(and(eq(alertChannels.id, channelId), eq(alertChannels.organizationId, orgId)));
  if (!channel) redirect("/channels");
  let error: string | null = null;
  try {
    await sendToChannel(channel.type, decrypt(channel.targetEncrypted), {
      kind: "test",
      title: "Test alert from Astrex Monitor",
      body: `This confirms that the "${channel.name}" channel can receive alerts.`,
      siteName: "Astrex Monitor",
      siteUrl: process.env.APP_URL ?? "https://example.com",
    });
  } catch (err) {
    error = (err as Error).message;
  }
  await db.insert(notifications).values({ channelId, kind: "test", dedupeKey: `test:${Date.now()}`, ok: !error, error });
  revalidatePath("/channels");
  if (error) back("/channels", "error", `Test failed: ${error}`);
  back("/channels", "notice", `Test alert sent to ${channel.name}`);
}
