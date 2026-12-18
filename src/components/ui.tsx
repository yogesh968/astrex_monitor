import type { ReactNode } from "react";
import type { SiteStatus } from "@/lib/sites";

const STATUS: Record<string, { label: string; dot: string; text: string; bg: string }> = {
  up: { label: "Up", dot: "bg-emerald-500", text: "text-emerald-700", bg: "bg-emerald-50" },
  down: { label: "Down", dot: "bg-red-500", text: "text-red-700", bg: "bg-red-50" },
  issue: { label: "Issue", dot: "bg-amber-500", text: "text-amber-700", bg: "bg-amber-50" },
  pending: { label: "Pending", dot: "bg-zinc-400", text: "text-zinc-600", bg: "bg-zinc-100" },
  unknown: { label: "Pending", dot: "bg-zinc-400", text: "text-zinc-600", bg: "bg-zinc-100" },
  off: { label: "Paused", dot: "bg-zinc-300", text: "text-zinc-500", bg: "bg-zinc-100" },
};

export function StatusBadge({ status, label }: { status: SiteStatus | "unknown" | "off" | string; label?: string }) {
  const s = STATUS[status] ?? STATUS.unknown;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${s.bg} ${s.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {label ?? s.label}
    </span>
  );
}

export function Card({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-200 bg-white">
      {(title || action) && (
        <header className="flex items-center justify-between border-b border-zinc-100 px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Flash({ error, notice }: { error?: string; notice?: string }) {
  if (!error && !notice) return null;
  return (
    <p
      role={error ? "alert" : "status"}
      className={`rounded-lg border px-4 py-2.5 text-sm ${error ? "border-red-200 bg-red-50 text-red-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}
    >
      {error ?? notice}
    </p>
  );
}

export const inputClass =
  "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none";
export const buttonClass =
  "inline-flex items-center justify-center rounded-lg bg-zinc-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
export const secondaryButtonClass =
  "inline-flex items-center justify-center rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50";
export const dangerButtonClass =
  "inline-flex items-center justify-center rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50";

export function formatPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return "–";
  return pct === 100 ? "100%" : `${pct.toFixed(pct >= 99.9 ? 3 : 2)}%`;
}

export function timeAgo(date: Date | null | undefined, now = Date.now()): string {
  if (!date) return "never";
  const s = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

export function formatDuration(from: Date, to: Date | null): string {
  const min = Math.max(1, Math.round(((to ?? new Date()).getTime() - from.getTime()) / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
  return `${Math.floor(min / 1440)} d`;
}

export const formatDate = (d: Date) =>
  d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

/** Response-time line chart. Failed checks are drawn as red marks on the baseline. */
export function ResponseChart({ points }: { points: { at: Date; ms: number | null; ok: boolean }[] }) {
  const W = 800;
  const H = 160;
  const pad = { l: 44, r: 8, t: 8, b: 20 };
  const good = points.filter((p) => p.ok && p.ms !== null);
  if (good.length < 2) return <p className="py-8 text-center text-sm text-zinc-500">Not enough data yet. The chart fills in as checks run.</p>;
  const t0 = points[0].at.getTime();
  const t1 = points[points.length - 1].at.getTime();
  const max = Math.max(...good.map((p) => p.ms!), 100) * 1.1;
  const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r);
  const y = (ms: number) => pad.t + (1 - ms / max) * (H - pad.t - pad.b);
  const line = good.map((p) => `${x(p.at.getTime()).toFixed(1)},${y(p.ms!).toFixed(1)}`).join(" ");
  const ticks = [0, 0.5, 1].map((f) => Math.round((max / 1.1) * f));
  const hhmm = (d: Date) => d.toISOString().slice(11, 16);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Response time over the last 24 hours">
      {ticks.map((ms) => (
        <g key={ms}>
          <line x1={pad.l} x2={W - pad.r} y1={y(ms)} y2={y(ms)} stroke="#e4e4e7" strokeWidth="1" />
          <text x={pad.l - 6} y={y(ms) + 4} textAnchor="end" fontSize="11" fill="#71717a">{ms} ms</text>
        </g>
      ))}
      <polyline points={line} fill="none" stroke="#18181b" strokeWidth="1.5" strokeLinejoin="round" />
      {points.filter((p) => !p.ok).map((p, i) => (
        <rect key={i} x={x(p.at.getTime()) - 1.5} y={pad.t} width="3" height={H - pad.t - pad.b} fill="#ef4444" opacity="0.55" />
      ))}
      <text x={pad.l} y={H - 4} fontSize="11" fill="#71717a">{hhmm(points[0].at)} UTC</text>
      <text x={W - pad.r} y={H - 4} fontSize="11" fill="#71717a" textAnchor="end">{hhmm(points[points.length - 1].at)} UTC</text>
    </svg>
  );
}

export function UptimeBars({ bars }: { bars: { day: string; pct: number | null }[] }) {
  const color = (p: number | null) => (p === null ? "bg-zinc-200" : p >= 99.9 ? "bg-emerald-500" : p >= 98 ? "bg-amber-400" : "bg-red-500");
  return (
    <div className="flex h-8 items-stretch gap-px" role="img" aria-label={`Daily uptime for the last ${bars.length} days`}>
      {bars.map((b) => (
        <div key={b.day} title={`${b.day}: ${b.pct === null ? "no data" : formatPct(b.pct)}`} className={`min-w-0 flex-1 rounded-sm ${color(b.pct)}`} />
      ))}
    </div>
  );
}
