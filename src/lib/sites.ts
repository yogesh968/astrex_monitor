import { asc, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { alertChannels, monitors, organizations, siteAlertChannels, sites, type Monitor } from "@/db/schema";
import { checks, defaultMonitorTypes } from "./checks";
import { assertSafeUrl } from "./checks/safe-url";

/** v1 has a single team. The organization row exists so customers can be added later. */
export async function getOrgId(db: DB): Promise<string> {
  const [existing] = await db.select({ id: organizations.id }).from(organizations).orderBy(asc(organizations.createdAt)).limit(1);
  if (existing) return existing.id;
  const [created] = await db.insert(organizations).values({ name: "My team" }).returning({ id: organizations.id });
  return created.id;
}

/** Accepts "example.com" as well as full URLs. Throws a readable error for anything unsafe. */
export async function normalizeUrl(input: string): Promise<string> {
  const raw = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  const { url } = await assertSafeUrl(withScheme);
  url.hash = "";
  return url.toString();
}

export async function createSite(db: DB, organizationId: string, input: { name?: string; url: string }) {
  const url = await normalizeUrl(input.url);
  const host = new URL(url).hostname.replace(/^www\./, "");
  const base = host.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  const slug = `${base}-${crypto.randomUUID().slice(0, 6)}`;
  const [site] = await db
    .insert(sites)
    .values({ organizationId, name: input.name?.trim() || host, url, statusPageSlug: slug })
    .returning();
  await db.insert(monitors).values(
    defaultMonitorTypes(url).map((type) => ({ siteId: site.id, type, intervalSeconds: checks[type].defaultIntervalSeconds })),
  );
  // New sites alert on every existing channel; this can be changed per site.
  const channels = await db.select({ id: alertChannels.id }).from(alertChannels).where(eq(alertChannels.organizationId, organizationId));
  if (channels.length) {
    await db.insert(siteAlertChannels).values(channels.map((c) => ({ siteId: site.id, channelId: c.id })));
  }
  return site;
}

export type SiteStatus = "up" | "down" | "issue" | "pending";

/** "down" = the site itself is unreachable; "issue" = it is up but another check is failing. */
export function siteStatus(list: Pick<Monitor, "type" | "status" | "enabled">[]): SiteStatus {
  const active = list.filter((m) => m.enabled);
  if (active.some((m) => m.type === "uptime" && m.status === "down")) return "down";
  if (active.some((m) => m.status === "down")) return "issue";
  if (!active.some((m) => m.status === "up")) return "pending";
  return "up";
}
