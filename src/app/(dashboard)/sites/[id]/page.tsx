import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/auth";
import {
  Card, Flash, ResponseChart, StatusBadge, UptimeBars, buttonClass, dangerButtonClass, formatDate, formatDuration,
  formatPct, inputClass, secondaryButtonClass, timeAgo,
} from "@/components/ui";
import { getDb } from "@/db";
import { alertChannels, checkResults, incidents, monitors, siteAlertChannels, sites } from "@/db/schema";
import { CHECK_TYPES, getCheck } from "@/lib/checks";
import { getOrgId, siteStatus } from "@/lib/sites";
import { currentTime, dailySeries, uptimeSince } from "@/lib/stats";
import { deleteSiteAction, runNowAction, setSiteChannelsAction, updateMonitorAction, updateSiteAction } from "../../../actions";

const INTERVALS: [number, string][] = [
  [60, "1 minute"], [300, "5 minutes"], [900, "15 minutes"], [3600, "1 hour"], [21_600, "6 hours"], [86_400, "1 day"],
];
const DAY = 86_400_000;

type Details = Record<string, unknown> | null;
type Problem = { url: string; problem: string };

function ResultDetails({ type, details }: { type: string; details: Details }) {
  if (!details) return null;
  if (type === "performance" && details.scores) {
    const scores = details.scores as Record<string, number | null>;
    const tone = (n: number | null) => (n === null ? "text-zinc-400" : n >= 90 ? "text-emerald-600" : n >= 50 ? "text-amber-600" : "text-red-600");
    return (
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {([["Performance", scores.performance], ["SEO", scores.seo], ["Accessibility", scores.accessibility], ["Best practices", scores.bestPractices]] as const).map(([label, n]) => (
          <div key={label}><span className={`text-lg font-semibold tabular-nums ${tone(n)}`}>{n ?? "–"}</span> <span className="text-zinc-500">{label}</span></div>
        ))}
        <div className="w-full text-xs text-zinc-500">
          LCP {String(details.lcp ?? "–")} · CLS {String(details.cls ?? "–")} · Blocking time {String(details.tbt ?? "–")} (mobile)
        </div>
      </div>
    );
  }
  if (type === "page") {
    const broken = (details.brokenLinks as Problem[] | undefined) ?? [];
    const js = (details.jsErrors as string[] | undefined) ?? [];
    const failed = (details.failedRequests as Problem[] | undefined) ?? [];
    if (!broken.length && !js.length && !failed.length && !details.screenshotUrl) return null;
    return (
      <div className="mt-3 flex flex-col gap-2 text-xs text-zinc-600">
        {broken.length > 0 && (
          <details open>
            <summary className="cursor-pointer font-medium text-zinc-800">{broken.length} broken link(s)</summary>
            <ul className="mt-1 list-disc pl-5">{broken.slice(0, 15).map((b) => <li key={b.url} className="break-all">{b.url} — {b.problem}</li>)}</ul>
          </details>
        )}
        {js.length > 0 && (
          <details open>
            <summary className="cursor-pointer font-medium text-zinc-800">{js.length} JavaScript error(s)</summary>
            <ul className="mt-1 list-disc pl-5">{js.slice(0, 10).map((e, i) => <li key={i} className="break-all font-mono">{e}</li>)}</ul>
          </details>
        )}
        {failed.length > 0 && (
          <details>
            <summary className="cursor-pointer font-medium text-zinc-800">{failed.length} resource(s) failed to load</summary>
            <ul className="mt-1 list-disc pl-5">{failed.slice(0, 15).map((f, i) => <li key={i} className="break-all">{f.url} — {f.problem}</li>)}</ul>
          </details>
        )}
        {typeof details.screenshotUrl === "string" && (
          <a href={details.screenshotUrl} target="_blank" rel="noreferrer" className="underline">View latest screenshot</a>
        )}
      </div>
    );
  }
  return null;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return { title: `Site ${(await params).id.slice(0, 8)}` };
}

export default async function SitePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  await requireUser();
  const { id } = await params;
  const { error, notice } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await getDb();
  const orgId = await getOrgId(db);
  const [site] = await db.select().from(sites).where(and(eq(sites.id, id), eq(sites.organizationId, orgId)));
  if (!site) notFound();

  const monitorRows = (await db.select().from(monitors).where(eq(monitors.siteId, id))).sort(
    (a, b) => CHECK_TYPES.indexOf(a.type as never) - CHECK_TYPES.indexOf(b.type as never),
  );
  const monitorIds = monitorRows.map((m) => m.id);
  const uptime = monitorRows.find((m) => m.type === "uptime");
  const now = currentTime();

  const [latest, chart, s24, s7, s30, bars, incidentRows, channels, linked] = await Promise.all([
    Promise.all(
      monitorRows.map(async (m) => {
        const [row] = await db
          .select({ details: checkResults.details })
          .from(checkResults)
          .where(and(eq(checkResults.monitorId, m.id), eq(checkResults.inconclusive, false)))
          .orderBy(desc(checkResults.checkedAt))
          .limit(1);
        return [m.id, (row?.details ?? null) as Details] as const;
      }),
    ).then((entries) => new Map(entries)),
    uptime
      ? db
          .select({ at: checkResults.checkedAt, ms: checkResults.responseTimeMs, ok: checkResults.ok })
          .from(checkResults)
          .where(and(eq(checkResults.monitorId, uptime.id), eq(checkResults.inconclusive, false), gte(checkResults.checkedAt, new Date(now - DAY))))
          .orderBy(asc(checkResults.checkedAt))
      : [],
    uptime ? uptimeSince(db, [uptime.id], new Date(now - DAY)) : new Map(),
    uptime ? uptimeSince(db, [uptime.id], new Date(now - 7 * DAY)) : new Map(),
    uptime ? uptimeSince(db, [uptime.id], new Date(now - 30 * DAY)) : new Map(),
    uptime ? dailySeries(db, uptime.id, 90) : [],
    monitorIds.length
      ? db.select().from(incidents).where(inArray(incidents.monitorId, monitorIds)).orderBy(desc(incidents.openedAt)).limit(20)
      : [],
    db.select().from(alertChannels).where(eq(alertChannels.organizationId, orgId)).orderBy(asc(alertChannels.name)),
    db.select({ channelId: siteAlertChannels.channelId }).from(siteAlertChannels).where(eq(siteAlertChannels.siteId, id)),
  ]);
  const linkedIds = new Set(linked.map((l) => l.channelId));
  const stat = (m: Map<string, { pct: number | null; avgMs: number | null }>) => (uptime ? m.get(uptime.id) : undefined);
  const typeOf = (monitorId: string) => monitorRows.find((m) => m.id === monitorId)?.type ?? "";

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/" className="text-sm text-zinc-500 hover:text-zinc-900">← All sites</Link>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight">
            {site.name} <StatusBadge status={siteStatus(monitorRows)} />
          </h1>
          <a href={site.url} target="_blank" rel="noreferrer" className="text-sm text-zinc-600 hover:underline">{site.url}</a>
        </div>
        <form action={runNowAction.bind(null, site.id)}>
          <button className={buttonClass}>Run checks now</button>
        </form>
      </div>
      <Flash error={error} notice={notice} />

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {([["Uptime 24h", formatPct(stat(s24)?.pct)], ["Uptime 7 days", formatPct(stat(s7)?.pct)], ["Uptime 30 days", formatPct(stat(s30)?.pct)], ["Avg response 24h", stat(s24)?.avgMs != null ? `${stat(s24)!.avgMs} ms` : "–"]] as const).map(([label, value]) => (
          <div key={label} className="rounded-xl border border-zinc-200 bg-white px-5 py-4">
            <div className="text-xs text-zinc-500">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      <Card title="Response time, last 24 hours">
        <ResponseChart points={chart} />
        {bars.length > 0 && (
          <div className="mt-5">
            <div className="mb-1.5 flex justify-between text-xs text-zinc-500"><span>90 days ago</span><span>Today</span></div>
            <UptimeBars bars={bars} />
          </div>
        )}
      </Card>

      <Card title="Checks">
        <ul className="-my-4 divide-y divide-zinc-100">
          {monitorRows.map((m) => (
            <li key={m.id} className="py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5">
                    <span className="font-medium">{getCheck(m.type)?.label ?? m.type}</span>
                    <StatusBadge status={m.enabled ? m.status : "off"} label={m.enabled && m.status === "down" && m.type !== "uptime" ? "Failing" : undefined} />
                  </div>
                  <p className="mt-1 text-sm text-zinc-600">{m.lastMessage ?? "Waiting for the first check."}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">Last checked {timeAgo(m.lastCheckedAt, now)}</p>
                </div>
                <form action={updateMonitorAction.bind(null, site.id, m.id)} className="flex items-center gap-2 text-sm">
                  <label className="flex items-center gap-1.5 text-zinc-600">
                    <input type="checkbox" name="enabled" defaultChecked={m.enabled} className="h-4 w-4" /> On
                  </label>
                  <select name="intervalSeconds" defaultValue={m.intervalSeconds} aria-label="Check interval" className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-sm">
                    {INTERVALS.map(([seconds, label]) => <option key={seconds} value={seconds}>Every {label}</option>)}
                    {!INTERVALS.some(([s]) => s === m.intervalSeconds) && <option value={m.intervalSeconds}>Every {m.intervalSeconds}s</option>}
                  </select>
                  <button className={secondaryButtonClass}>Save</button>
                </form>
              </div>
              <ResultDetails type={m.type} details={latest.get(m.id) ?? null} />
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Incidents">
        {incidentRows.length === 0 ? (
          <p className="text-sm text-zinc-500">No incidents recorded.</p>
        ) : (
          <ul className="-my-3 divide-y divide-zinc-100 text-sm">
            {incidentRows.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                <StatusBadge status={i.closedAt ? "up" : "down"} label={i.closedAt ? "Resolved" : "Ongoing"} />
                <span className="font-medium">{getCheck(typeOf(i.monitorId))?.label}</span>
                <span className="min-w-0 flex-1 truncate text-zinc-600">{i.cause}</span>
                <span className="text-xs text-zinc-500">{formatDate(i.openedAt)} · {formatDuration(i.openedAt, i.closedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Settings">
          <form action={updateSiteAction.bind(null, site.id)} className="flex flex-col gap-3 text-sm">
            <label className="flex flex-col gap-1">Name<input name="name" defaultValue={site.name} required className={inputClass} /></label>
            <label className="flex flex-col gap-1">Address<input name="url" defaultValue={site.url} required className={inputClass} /></label>
            <label className="flex flex-col gap-1">
              Text that must appear on the page (optional)
              <input name="keyword" defaultValue={typeof uptime?.config.keyword === "string" ? uptime.config.keyword : ""} placeholder="e.g. Add to cart" className={inputClass} />
              <span className="text-xs text-zinc-500">Catches pages that load but show an error or the wrong content.</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="statusPagePublic" defaultChecked={site.statusPagePublic} className="h-4 w-4" /> Public status page
            </label>
            {site.statusPagePublic && (
              <Link href={`/status/${site.statusPageSlug}`} className="text-xs text-zinc-600 underline">/status/{site.statusPageSlug}</Link>
            )}
            <div><button className={buttonClass}>Save settings</button></div>
          </form>
        </Card>

        <div className="flex flex-col gap-6">
          <Card title="Alert channels">
            {channels.length === 0 ? (
              <p className="text-sm text-zinc-500">No channels yet. <Link href="/channels" className="underline">Add one</Link> to be told when this site has a problem.</p>
            ) : (
              <form action={setSiteChannelsAction.bind(null, site.id)} className="flex flex-col gap-2 text-sm">
                {channels.map((c) => (
                  <label key={c.id} className="flex items-center gap-2">
                    <input type="checkbox" name="channel" value={c.id} defaultChecked={linkedIds.has(c.id)} className="h-4 w-4" />
                    {c.name} <span className="text-xs text-zinc-500">{c.type}</span>
                  </label>
                ))}
                <div className="mt-1"><button className={secondaryButtonClass}>Save channels</button></div>
              </form>
            )}
          </Card>
          <Card title="Remove site">
            <form action={deleteSiteAction.bind(null, site.id)} className="flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-600">
              <span>Stops monitoring and deletes this site&apos;s history.</span>
              <button className={dangerButtonClass}>Remove site</button>
            </form>
          </Card>
        </div>
      </div>
    </>
  );
}
