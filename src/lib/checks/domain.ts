import { getDomain } from "tldts";
import { safeFetch } from "./safe-url";
import type { Check } from "./types";

/** Domain registration expiry, read from RDAP (the structured successor to WHOIS). */
export const domainCheck: Check = {
  type: "domain",
  label: "Domain expiry",
  defaultIntervalSeconds: 86_400,
  failureThreshold: 1,
  timeoutMs: 30_000,
  async run({ url }) {
    const domain = getDomain(url);
    if (!domain) return { ok: true, inconclusive: true, message: "No registrable domain in this URL" };
    try {
      // rdap.org redirects to the registry that is authoritative for the TLD.
      const res = await safeFetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
        timeoutMs: 20_000,
        headers: { accept: "application/rdap+json" },
      });
      if (res.status === 404) {
        return { ok: true, inconclusive: true, message: `No public registration data for ${domain}`, details: { domain } };
      }
      if (!res.ok) {
        return { ok: true, inconclusive: true, message: `Registry lookup failed (HTTP ${res.status})`, details: { domain } };
      }
      const data = (await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
      const event = data.events?.find((e) => e.eventAction === "expiration");
      const expiresAt = event?.eventDate ? new Date(event.eventDate) : null;
      if (!expiresAt || Number.isNaN(expiresAt.getTime())) {
        return { ok: true, inconclusive: true, message: `Registry does not publish an expiry date for ${domain}`, details: { domain } };
      }
      const daysLeft = Math.floor((expiresAt.getTime() - Date.now()) / 86_400_000);
      const details = { domain, daysLeft, expiresAt: expiresAt.toISOString() };
      if (daysLeft < 0) {
        return { ok: false, message: `Domain ${domain} expired ${-daysLeft} day(s) ago`, expiresAt, details };
      }
      return { ok: true, message: `${domain} is registered for ${daysLeft} more day(s)`, expiresAt, details };
    } catch {
      return { ok: true, inconclusive: true, message: "Registry lookup did not respond", details: { domain } };
    }
  },
};
