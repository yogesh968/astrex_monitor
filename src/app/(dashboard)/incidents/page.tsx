import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import { requireUser } from "@/auth";
import { StatusBadge, formatDate, formatDuration } from "@/components/ui";
import { getDb } from "@/db";
import { incidents, monitors, sites } from "@/db/schema";
import { getCheck } from "@/lib/checks";
import { getOrgId } from "@/lib/sites";

export const metadata = { title: "Incidents" };

export default async function IncidentsPage() {
  await requireUser();
  const db = await getDb();
  const rows = await db
    .select({ incident: incidents, type: monitors.type, siteId: sites.id, siteName: sites.name })
    .from(incidents)
    .innerJoin(monitors, eq(monitors.id, incidents.monitorId))
    .innerJoin(sites, eq(sites.id, monitors.siteId))
    .where(eq(sites.organizationId, await getOrgId(db)))
    .orderBy(desc(incidents.openedAt))
    .limit(100);
  const ongoing = rows.filter((r) => !r.incident.closedAt).length;
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Incidents</h1>
        <p className="text-sm text-zinc-600">{ongoing ? `${ongoing} ongoing` : "Nothing ongoing"} · latest 100 shown</p>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500">No incidents recorded yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-100 text-left text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-5 py-2.5 font-medium">State</th>
                <th className="px-3 py-2.5 font-medium">Site</th>
                <th className="px-3 py-2.5 font-medium">Check</th>
                <th className="px-3 py-2.5 font-medium">Cause</th>
                <th className="px-3 py-2.5 font-medium">Started</th>
                <th className="px-5 py-2.5 text-right font-medium">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map(({ incident, type, siteId, siteName }) => (
                <tr key={incident.id}>
                  <td className="px-5 py-3"><StatusBadge status={incident.closedAt ? "up" : "down"} label={incident.closedAt ? "Resolved" : "Ongoing"} /></td>
                  <td className="px-3 py-3"><Link href={`/sites/${siteId}`} className="font-medium hover:underline">{siteName}</Link></td>
                  <td className="px-3 py-3 text-zinc-600">{getCheck(type)?.label ?? type}</td>
                  <td className="max-w-xs truncate px-3 py-3 text-zinc-600" title={incident.cause}>{incident.cause}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-zinc-500">{formatDate(incident.openedAt)}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-zinc-600">{formatDuration(incident.openedAt, incident.closedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
