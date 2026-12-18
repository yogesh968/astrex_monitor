import { and, desc, eq, inArray } from "drizzle-orm";
import { notFound } from "next/navigation";
import { UptimeBars, formatDate, formatDuration, formatPct } from "@/components/ui";
import { getDb } from "@/db";
import { incidents, monitors, sites } from "@/db/schema";
import { siteStatus } from "@/lib/sites";
import { dailySeries, overallPct } from "@/lib/stats";

export const dynamic = "force-dynamic";

async function load(slug: string) {
  const db = await getDb();
  const [site] = await db.select().from(sites).where(and(eq(sites.statusPageSlug, slug), eq(sites.statusPagePublic, true)));
  return site ? { db, site } : null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const found = await load((await params).slug);
  return { title: found ? `${found.site.name} status` : "Status", robots: { index: false } };
}

const HEADLINE = {
  up: { text: "All systems operational", cls: "bg-emerald-600" },
  down: { text: "Site is currently down", cls: "bg-red-600" },
  issue: { text: "Site is up, with a known issue", cls: "bg-amber-500" },
  pending: { text: "Waiting for the first check", cls: "bg-zinc-500" },
} as const;

/** Public page. Shows uptime only; internal details such as error messages stay private. */
export default async function StatusPage({ params }: { params: Promise<{ slug: string }> }) {
  const found = await load((await params).slug);
  if (!found) notFound();
  const { db, site } = found;
  const monitorRows = await db.select().from(monitors).where(eq(monitors.siteId, site.id));
  const uptime = monitorRows.find((m) => m.type === "uptime");
  // Only the uptime check is public: it is the one visitors experience.
  const status = uptime ? siteStatus([uptime]) : "pending";
  const bars = uptime ? await dailySeries(db, uptime.id, 90) : [];
  const history = uptime
    ? await db.select().from(incidents).where(inArray(incidents.monitorId, [uptime.id])).orderBy(desc(incidents.openedAt)).limit(10)
    : [];
  const head = HEADLINE[status];
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-6 py-12">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{site.name}</h1>
        <a href={site.url} className="text-sm text-zinc-600 hover:underline">{new URL(site.url).host}</a>
      </div>
      <div className={`rounded-xl px-5 py-4 text-lg font-medium text-white ${head.cls}`}>{head.text}</div>

      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold">Uptime, last 90 days</h2>
          <span className="text-sm tabular-nums text-zinc-600">{formatPct(overallPct(bars))}</span>
        </div>
        <UptimeBars bars={bars} />
        <div className="mt-1.5 flex justify-between text-xs text-zinc-500"><span>90 days ago</span><span>Today</span></div>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <h2 className="mb-3 text-sm font-semibold">Past incidents</h2>
        {history.length === 0 ? (
          <p className="text-sm text-zinc-500">No downtime recorded.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm">
            {history.map((i) => (
              <li key={i.id} className="flex justify-between gap-4 py-2">
                <span>{i.closedAt ? "Downtime" : "Ongoing downtime"}</span>
                <span className="text-zinc-500">{formatDate(i.openedAt)} · {formatDuration(i.openedAt, i.closedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-center text-xs text-zinc-400">
        {uptime?.lastCheckedAt ? `Last checked ${formatDate(uptime.lastCheckedAt)}` : ""} · Monitored by Astrex Monitor
      </p>
    </main>
  );
}
