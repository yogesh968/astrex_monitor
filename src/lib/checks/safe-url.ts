import dns from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch, type RequestInit, type Response } from "undici";
import { USER_AGENT } from "./types";

/**
 * The monitor fetches URLs typed in by users. Without these guards a URL such as
 * http://169.254.169.254/ or http://localhost:5432/ would make our server probe
 * its own network (SSRF). Every hostname is checked before the request, and again
 * at connect time so a DNS answer cannot change between the check and the request.
 */

export class UnsafeUrlError extends Error {}

/** Tests and local development may target localhost. Never set in production. */
const allowPrivate = () => process.env.ALLOW_PRIVATE_URLS === "1";

function ipv4IsPrivate(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function expandIpv6(ip: string): number[] | null {
  let s = ip.split("%")[0];
  // Trailing dotted IPv4 (::ffff:1.2.3.4) becomes two hex groups.
  const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [p, q, r, t] = v4.slice(1).map(Number);
    s = s.slice(0, v4.index) + ((p << 8) | q).toString(16) + ":" + ((r << 8) | t).toString(16);
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : null;
  const groups =
    t === null ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g || "0", 16));
  return nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : nums;
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4IsPrivate(ip);
  if (!net.isIPv6(ip)) return true; // not an IP at all: refuse
  const g = expandIpv6(ip);
  if (!g) return true;
  const embedded = () => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  const firstFiveZero = g.slice(0, 5).every((n) => n === 0);
  if (firstFiveZero && (g[5] === 0xffff || g[5] === 0)) {
    // ::, ::1, IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d)
    if (g[5] === 0 && g[6] === 0 && g[7] <= 1) return true;
    return ipv4IsPrivate(embedded());
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return ipv4IsPrivate(embedded()); // NAT64
  if (g[0] === 0x2002) return ipv4IsPrivate(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`); // 6to4
  return (
    (g[0] & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g[0] & 0xff00) === 0xff00 || // multicast
    (g[0] === 0x2001 && g[1] === 0x0db8) // documentation
  );
}

/** Parses and validates a URL, resolving its hostname. Returns the URL and the vetted addresses. */
export async function assertSafeUrl(raw: string): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Only http and https URLs can be monitored");
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError("URLs with embedded credentials are not allowed");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await dns.promises.lookup(host, { all: true })).map((a) => a.address);
    } catch {
      throw new UnsafeUrlError(`Could not resolve ${host}`);
    }
  }
  if (addresses.length === 0) throw new UnsafeUrlError(`Could not resolve ${host}`);
  if (!allowPrivate() && addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError("This address points to a private or internal network");
  }
  return { url, addresses };
}

// Connect-time guard: the socket only opens to addresses that pass the same test.
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, result) => {
    if (err) return callback(err, "", 4);
    const list = result as dns.LookupAddress[];
    if (!allowPrivate() && list.some((a) => isPrivateAddress(a.address))) {
      return callback(new UnsafeUrlError("This address points to a private or internal network"), "", 4);
    }
    if ((options as dns.LookupOptions).all) {
      (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    } else {
      callback(null, list[0].address, list[0].family);
    }
  });
};

const agent = new Agent({
  connect: { lookup: guardedLookup, timeout: 10_000 },
  headersTimeout: 30_000,
  bodyTimeout: 30_000,
});

export interface SafeFetchOptions extends Omit<RequestInit, "redirect" | "dispatcher"> {
  timeoutMs?: number;
  maxRedirects?: number;
}

/** fetch() that validates every hop of a redirect chain. */
export async function safeFetch(
  raw: string,
  { timeoutMs = 15_000, maxRedirects = 5, headers, ...init }: SafeFetchOptions = {},
): Promise<Response & { finalUrl: string; redirects: number }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let current = raw;
  let method = init.method ?? "GET";
  let body = init.body;
  for (let hop = 0; ; hop++) {
    const { url } = await assertSafeUrl(current);
    const res = await undiciFetch(url, {
      ...init,
      method,
      body,
      headers: { "user-agent": USER_AGENT, accept: "*/*", ...(headers as Record<string, string>) },
      redirect: "manual",
      dispatcher: agent,
      signal,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects})`);
      await res.body?.cancel().catch(() => {});
      current = new URL(location, url).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    return Object.assign(res, { finalUrl: url.toString(), redirects: hop });
  }
}

/** Reads at most `limit` bytes of a response body as text. */
export async function readBodyCapped(res: Response, limit = 1_000_000): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, limit).toString("utf8");
}

/** True when the server could not be reached at all, as opposed to answering badly. The uptime check owns that case. */
export function isUnreachable(err: unknown): boolean {
  const e = err as { name?: string; code?: string; cause?: { code?: string } };
  const code = e?.cause?.code ?? e?.code ?? "";
  return (
    e?.name === "TimeoutError" ||
    ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code)
  );
}

/** Turns low-level network errors into a sentence a site owner can act on. */
export function describeError(err: unknown): string {
  if (err instanceof UnsafeUrlError) return err.message;
  const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = e?.cause?.code ?? e?.code;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "Timed out waiting for a response";
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "Domain name could not be resolved (DNS failure)";
    case "ECONNREFUSED":
      return "Connection refused by the server";
    case "ECONNRESET":
      return "Connection was reset by the server";
    case "UND_ERR_CONNECT_TIMEOUT":
    case "ETIMEDOUT":
      return "Timed out connecting to the server";
    case "CERT_HAS_EXPIRED":
      return "SSL certificate has expired";
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
      return "SSL certificate is self-signed";
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return "SSL certificate does not match the domain";
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      return "SSL certificate chain is incomplete or untrusted";
  }
  if (e?.cause instanceof UnsafeUrlError) return e.cause.message;
  // OpenSSL errors look like "...:SSL routines:ssl3_read_bytes:tlsv1 unrecognized name:..."; keep only the reason.
  const raw = e?.cause?.message || e?.message || "";
  const tlsReason = raw.match(/SSL routines:[^:]*:([^:]+):/)?.[1];
  if (tlsReason || code?.startsWith("ERR_SSL") || code?.startsWith("ERR_TLS")) {
    return `Secure connection (TLS) failed${tlsReason ? `: ${tlsReason}` : ""}`;
  }
  return e?.cause?.message || e?.message || "Request failed";
}
