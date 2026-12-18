import { describeError, readBodyCapped, safeFetch } from "./safe-url";
import type { Check, CheckInput, CheckResult } from "./types";

async function attempt({ url, config }: CheckInput): Promise<CheckResult> {
  const keyword = typeof config.keyword === "string" ? config.keyword.trim() : "";
  const started = performance.now();
  try {
    const res = await safeFetch(url, { timeoutMs: 15_000 });
    const responseTimeMs = Math.round(performance.now() - started);
    const base = { responseTimeMs, statusCode: res.status, details: { finalUrl: res.finalUrl, redirects: res.redirects } };
    if (res.status >= 400) {
      await res.body?.cancel().catch(() => {});
      return { ...base, ok: false, message: `Returned HTTP ${res.status}` };
    }
    if (keyword) {
      const body = await readBodyCapped(res);
      if (!body.toLowerCase().includes(keyword.toLowerCase())) {
        return { ...base, ok: false, message: `Page loaded but the text "${keyword}" is missing` };
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
    return { ...base, ok: true, message: `HTTP ${res.status} in ${responseTimeMs} ms` };
  } catch (err) {
    return { ok: false, message: describeError(err), responseTimeMs: Math.round(performance.now() - started) };
  }
}

export const uptimeCheck: Check = {
  type: "uptime",
  label: "Uptime",
  defaultIntervalSeconds: 300,
  failureThreshold: 2,
  timeoutMs: 45_000,
  async run(input) {
    const first = await attempt(input);
    if (first.ok) return first;
    // One immediate retry so a single dropped packet is not counted as a failure.
    await new Promise((r) => setTimeout(r, Number(input.config.retryDelayMs ?? 3000)));
    const second = await attempt(input);
    return second.ok ? { ...second, details: { ...second.details, retried: true } } : second;
  },
};
