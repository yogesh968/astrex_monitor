import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { safeFetch } from "@/lib/checks/safe-url";
import { uptimeCheck } from "@/lib/checks/uptime";

let server: http.Server;
let base: string;
let flakyHits = 0;

beforeAll(async () => {
  process.env.ALLOW_PRIVATE_URLS = "1";
  server = http.createServer((req, res) => {
    switch (req.url) {
      case "/ok":
        return res.end("<h1>Welcome to the shop</h1>");
      case "/500":
        res.statusCode = 500;
        return res.end("boom");
      case "/redirect":
        res.writeHead(302, { location: "/ok" });
        return res.end();
      case "/loop":
        res.writeHead(302, { location: "/loop" });
        return res.end();
      case "/flaky":
        res.statusCode = flakyHits++ === 0 ? 503 : 200;
        return res.end("ok");
      case "/slow":
        return; // never answers
      default:
        res.statusCode = 404;
        return res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  delete process.env.ALLOW_PRIVATE_URLS;
  server.closeAllConnections();
  server.close();
});

const run = (path: string, config: Record<string, unknown> = {}) =>
  uptimeCheck.run({ url: base + path, config: { retryDelayMs: 10, ...config } });

describe("uptime check", () => {
  it("passes on 200 and records timing", async () => {
    const r = await run("/ok");
    expect(r).toMatchObject({ ok: true, statusCode: 200 });
    expect(r.responseTimeMs).toBeGreaterThanOrEqual(0);
  });

  it("fails on 500", async () => {
    expect(await run("/500")).toMatchObject({ ok: false, statusCode: 500, message: "Returned HTTP 500" });
  });

  it("fails on 404", async () => {
    expect(await run("/missing")).toMatchObject({ ok: false, statusCode: 404 });
  });

  it("follows redirects", async () => {
    const r = await run("/redirect");
    expect(r).toMatchObject({ ok: true, statusCode: 200 });
    expect(r.details).toMatchObject({ redirects: 1 });
  });

  it("fails on a redirect loop", async () => {
    const r = await run("/loop");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Too many redirects/);
  });

  it("checks for a keyword", async () => {
    expect((await run("/ok", { keyword: "welcome" })).ok).toBe(true);
    const missing = await run("/ok", { keyword: "checkout" });
    expect(missing.ok).toBe(false);
    expect(missing.message).toMatch(/"checkout" is missing/);
  });

  it("retries once before reporting a failure", async () => {
    const r = await run("/flaky");
    expect(r.ok).toBe(true);
    expect(r.details).toMatchObject({ retried: true });
  });

  it("reports a refused connection in plain words", async () => {
    const closed = http.createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    const r = await uptimeCheck.run({ url: `http://127.0.0.1:${port}/`, config: { retryDelayMs: 10 } });
    expect(r).toMatchObject({ ok: false, message: "Connection refused by the server" });
  });

  it("times out on a server that never answers", async () => {
    await expect(safeFetch(base + "/slow", { timeoutMs: 300 })).rejects.toMatchObject({ name: "TimeoutError" });
  });
});
