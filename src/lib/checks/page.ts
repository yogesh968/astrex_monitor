import fs from "node:fs";
import net from "node:net";
import { assertSafeUrl, describeError, isPrivateAddress, safeFetch } from "./safe-url";
import { USER_AGENT, type Check } from "./types";

const LOCAL_CHROME = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
];

async function launch() {
  const { default: puppeteer } = await import("puppeteer-core");
  const local = process.env.CHROME_PATH ?? LOCAL_CHROME.find((p) => fs.existsSync(p));
  // On Vercel (Linux) there is no installed browser, so use the bundled serverless Chromium.
  if (process.env.VERCEL || !local) {
    const { default: chromium } = await import("@sparticuz/chromium");
    return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
  }
  return puppeteer.launch({ executablePath: local, headless: true, args: ["--no-sandbox"] });
}

function hostIsInternal(hostname: string): boolean {
  if (process.env.ALLOW_PRIVATE_URLS === "1") return false;
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return true;
  return net.isIP(host) !== 0 && isPrivateAddress(host);
}

async function findBrokenLinks(links: string[]): Promise<{ url: string; problem: string }[]> {
  const broken: { url: string; problem: string }[] = [];
  const queue = [...links];
  const worker = async () => {
    for (let link = queue.shift(); link; link = queue.shift()) {
      try {
        let res = await safeFetch(link, { method: "HEAD", timeoutMs: 10_000 });
        // Some servers reject HEAD; confirm with GET before calling a link broken.
        if (res.status >= 400) {
          res = await safeFetch(link, { timeoutMs: 10_000 });
          await res.body?.cancel().catch(() => {});
        }
        // 401/403/429 usually mean "bots not welcome", not "page is gone".
        if (res.status >= 400 && ![401, 403, 429].includes(res.status)) {
          broken.push({ url: link, problem: `HTTP ${res.status}` });
        }
      } catch (err) {
        const problem = describeError(err);
        if (!problem.startsWith("Timed out")) broken.push({ url: link, problem });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return broken;
}

/** Loads the page in a real browser and reports what a visitor would hit. */
export const pageCheck: Check = {
  type: "page",
  label: "Page health",
  defaultIntervalSeconds: 3600,
  failureThreshold: 2,
  timeoutMs: 55_000,
  async run({ url, config }) {
    const maxLinks = Number(config.maxLinks ?? 30);
    try {
      await assertSafeUrl(url);
    } catch (err) {
      return { ok: false, message: describeError(err) };
    }
    let browser: Awaited<ReturnType<typeof launch>>;
    try {
      browser = await launch();
    } catch (err) {
      return { ok: true, inconclusive: true, message: `Browser could not start: ${(err as Error).message}`.slice(0, 300) };
    }
    try {
      const page = await browser.newPage();
      await page.setUserAgent(USER_AGENT);
      await page.setViewport({ width: 1280, height: 800 });
      const jsErrors: string[] = [];
      const consoleErrors: string[] = [];
      const failedRequests: { url: string; problem: string }[] = [];

      await page.setRequestInterception(true);
      page.on("request", (req) => {
        let internal = false;
        try {
          const u = new URL(req.url());
          internal = (u.protocol === "http:" || u.protocol === "https:") && hostIsInternal(u.hostname);
        } catch {}
        if (internal) void req.abort("blockedbyclient");
        else void req.continue();
      });
      page.on("pageerror", (e) => jsErrors.push(String((e as Error)?.message ?? e).slice(0, 300)));
      page.on("console", (m) => {
        if (m.type() === "error" && consoleErrors.length < 20) consoleErrors.push(m.text().slice(0, 300));
      });
      page.on("response", (r) => {
        if (r.status() >= 400 && failedRequests.length < 30 && r.url() !== url) {
          failedRequests.push({ url: r.url().slice(0, 300), problem: `HTTP ${r.status()}` });
        }
      });

      const started = performance.now();
      let status = 0;
      try {
        const response = await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
        status = response?.status() ?? 0;
      } catch (err) {
        // A page that cannot be reached at all is already reported by the uptime check.
        return { ok: true, inconclusive: true, message: `Page could not be opened in the browser: ${(err as Error).message}`.slice(0, 300) };
      }
      const loadTimeMs = Math.round(performance.now() - started);

      const dom = await page.evaluate(() => ({
        title: document.title,
        textLength: (document.body?.innerText ?? "").trim().length,
        media: document.querySelectorAll("img, svg, canvas, video, iframe").length,
        links: Array.from(document.querySelectorAll("a[href]"), (a) => (a as HTMLAnchorElement).href),
      }));
      const blank = dom.textLength < 20 && dom.media === 0;
      const links = [...new Set(dom.links.filter((l) => /^https?:/.test(l)).map((l) => l.split("#")[0]))]
        .filter((l) => l !== url)
        .slice(0, maxLinks);
      const brokenLinks = await findBrokenLinks(links);

      let screenshotUrl: string | undefined;
      if (process.env.BLOB_READ_WRITE_TOKEN) {
        try {
          const shot = await page.screenshot({ type: "jpeg", quality: 60 });
          const { put } = await import("@vercel/blob");
          const key = `screenshots/${new URL(url).hostname}/${Date.now()}.jpg`;
          screenshotUrl = (await put(key, Buffer.from(shot), { access: "public", contentType: "image/jpeg" })).url;
        } catch {}
      }

      const details = {
        title: dom.title,
        loadTimeMs,
        linksChecked: links.length,
        brokenLinks,
        jsErrors,
        consoleErrors,
        failedRequests,
        screenshotUrl,
      };
      const problems: string[] = [];
      if (status >= 400) problems.push(`page returned HTTP ${status}`);
      if (blank) problems.push("page rendered blank");
      if (jsErrors.length) problems.push(`${jsErrors.length} JavaScript error(s)`);
      if (brokenLinks.length) problems.push(`${brokenLinks.length} broken link(s)`);
      const base = { responseTimeMs: loadTimeMs, statusCode: status || undefined, details };
      if (problems.length) {
        const msg = problems.join(", ");
        return { ...base, ok: false, message: msg[0].toUpperCase() + msg.slice(1) };
      }
      return { ...base, ok: true, message: `Rendered in ${loadTimeMs} ms, ${links.length} link(s) checked, no problems` };
    } catch (err) {
      return { ok: true, inconclusive: true, message: `Browser check failed: ${(err as Error).message}`.slice(0, 300) };
    } finally {
      await browser.close().catch(() => {});
    }
  },
};
