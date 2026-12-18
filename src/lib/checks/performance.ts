import type { Check } from "./types";

interface PsiResponse {
  lighthouseResult?: {
    categories?: Record<string, { score: number | null }>;
    audits?: Record<string, { numericValue?: number; displayValue?: string }>;
  };
  error?: { message?: string };
}

/** Performance and SEO scores from Google PageSpeed Insights (Lighthouse run on Google's servers). */
export const performanceCheck: Check = {
  type: "performance",
  label: "Performance & SEO",
  defaultIntervalSeconds: 86_400,
  failureThreshold: 2,
  timeoutMs: 90_000,
  async run({ url, config }) {
    const minPerformance = Number(config.minPerformance ?? 50);
    const minSeo = Number(config.minSeo ?? 70);
    const api = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
    api.searchParams.set("url", url);
    api.searchParams.set("strategy", "mobile");
    for (const c of ["performance", "seo", "accessibility", "best-practices"]) api.searchParams.append("category", c);
    if (process.env.PAGESPEED_API_KEY) api.searchParams.set("key", process.env.PAGESPEED_API_KEY);
    try {
      const res = await fetch(api, { signal: AbortSignal.timeout(80_000) });
      const data = (await res.json()) as PsiResponse;
      const lh = data.lighthouseResult;
      if (res.status === 429 || /quota/i.test(data.error?.message ?? "")) {
        return { ok: true, inconclusive: true, message: "PageSpeed daily quota reached. Set PAGESPEED_API_KEY to get your own quota." };
      }
      if (!res.ok || !lh?.categories) {
        return { ok: true, inconclusive: true, message: `PageSpeed could not test this page: ${data.error?.message ?? `HTTP ${res.status}`}`.slice(0, 300) };
      }
      const score = (k: string) => {
        const s = lh.categories?.[k]?.score;
        return typeof s === "number" ? Math.round(s * 100) : null;
      };
      const scores = {
        performance: score("performance"),
        seo: score("seo"),
        accessibility: score("accessibility"),
        bestPractices: score("best-practices"),
      };
      const audit = (k: string) => lh.audits?.[k]?.displayValue ?? null;
      const details = {
        scores,
        lcp: audit("largest-contentful-paint"),
        cls: audit("cumulative-layout-shift"),
        tbt: audit("total-blocking-time"),
        fcp: audit("first-contentful-paint"),
        thresholds: { minPerformance, minSeo },
      };
      const problems: string[] = [];
      if (scores.performance !== null && scores.performance < minPerformance) {
        problems.push(`performance score ${scores.performance} is below ${minPerformance}`);
      }
      if (scores.seo !== null && scores.seo < minSeo) problems.push(`SEO score ${scores.seo} is below ${minSeo}`);
      const summary = `Performance ${scores.performance ?? "–"}, SEO ${scores.seo ?? "–"}, accessibility ${scores.accessibility ?? "–"}`;
      return problems.length
        ? { ok: false, message: `Mobile ${problems.join(" and ")}`, details }
        : { ok: true, message: summary, details };
    } catch {
      return { ok: true, inconclusive: true, message: "PageSpeed did not respond in time" };
    }
  },
};
