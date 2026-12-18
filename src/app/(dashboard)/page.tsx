import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import Link from "next/link";
import { requireUser } from "@/auth";
import { Card, Flash, StatusBadge, buttonClass, formatPct, inputClass, timeAgo } from "@/components/ui";
import { getDb } from "@/db";
import { incidents, monitors, sites } from "@/db/schema";
import { getOrgId, siteStatus } from "@/lib/sites";
import { since, uptimeSince } from "@/lib/stats";
import { addSitesAction } from "../actions";

export const metadata = { title: "Sites" };

export default async function SitesPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  await requireUser();
  const { error, notice } = await searchParams;
  const db = await getDb();
  const orgId = await getOrgId(db);
  const siteRows = await db.select().from(sites).where(eq(sites.organizationId, orgId)).orderBy(asc(sites.name));
  const ids = siteRows.map((s) => s.id);
  const monitorRows = ids.length ? await db.select().from(monitors).where(inArray(monitors.siteId, ids)) : [];
  const uptimeIds = monitorRows.filter((m) => m.type === "uptime").map((m) => m.id);
  const stats = await uptimeSince(db, uptimeIds, since(86_400_000));
  const openRows = monitorRows.length
    ? await db
        .select({ monitorId: incidents.monitorId, cause: incidents.cause })
        .from(incidents)
        .where(and(isNull(incidents.closedAt), inArray(incidents.monitorId, monitorRows.map((m) => m.id))))
    : [];

  const rows = siteRows.map((site) => {
    const own = monitorRows.filter((m) => m.siteId === site.id);
    const uptime = own.find((m) => m.type === "uptime");
    const open = openRows.filter((i) => own.some((m) => m.id === i.monitorId));
    return { site, status: siteStatus(own), uptime, stat: uptime ? stats.get(uptime.id) : undefined, open };
  });
  const order = { down: 0, issue: 1, pending: 2, up: 3 };
  rows.sort((a, b) => order[a.status] - order[b.status]);
  const count = (s: string) => rows.filter((r) => r.status === s).length;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Sites</h1>
          <p className="text-sm text-zinc-600">
            {rows.length === 0
              ? "Nothing is being monitored yet."
              : `${rows.length} monitored · ${count("up")} up · ${count("down")} down · ${count("issue")} with issues`}
          </p>
        </div>
      </div>
      <Flash error={error} notice={notice} />

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-100 text-left text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-5 py-2.5 font-medium">Site</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="px-3 py-2.5 text-right font-medium">Uptime 24h</th>
                <th className="px-3 py-2.5 text-right font-medium">Response</th>
                <th className="px-5 py-2.5 text-right font-medium">Checked</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map(({ site, status, uptime, stat, open }) => (
                <tr key={site.id} className="hover:bg-zinc-50">
                  <td className="px-5 py-3">
                    <Link href={`/sites/${site.id}`} className="font-medium text-zinc-900 hover:underline">{site.name}</Link>
                    <div className="max-w-xs truncate text-xs text-zinc-500">{open[0]?.cause ?? site.url}</div>
                  </td>
                  <td className="px-3 py-3"><StatusBadge status={status} /></td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatPct(stat?.pct)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{stat?.avgMs != null ? `${stat.avgMs} ms` : "–"}</td>
                  <td className="px-5 py-3 text-right text-zinc-500">{timeAgo(uptime?.lastCheckedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Card title="Add websites">
        <form action={addSitesAction} className="flex flex-col gap-3">
          <label htmlFor="sites" className="text-sm text-zinc-600">
            One per line. Just the address is enough; nothing needs to be installed on the site. To set a name, write <code className="rounded bg-zinc-100 px-1">Name, address</code>.
          </label>
          <textarea id="sites" name="sites" rows={3} required placeholder={"example.com\nClient shop, https://shop.example.com"} className={`${inputClass} font-mono`} />
          <div><button className={buttonClass}>Start monitoring</button></div>
        </form>
      </Card>
    </>
  );
}
