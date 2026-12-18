import tls from "node:tls";
import { assertSafeUrl, describeError, isUnreachable } from "./safe-url";
import type { Check } from "./types";

export const sslCheck: Check = {
  type: "ssl",
  label: "SSL certificate",
  defaultIntervalSeconds: 86_400,
  failureThreshold: 1,
  timeoutMs: 20_000,
  async run({ url: raw }) {
    try {
      const { url, addresses } = await assertSafeUrl(raw);
      if (url.protocol !== "https:") {
        return { ok: false, message: "Site is not served over HTTPS" };
      }
      const servername = url.hostname;
      const info = await new Promise<{ validTo: Date; authorized: boolean; error?: string; issuer?: string }>(
        (resolve, reject) => {
          const socket = tls.connect(
            // Connect to the address we already vetted; verify the name ourselves via `servername`.
            { host: addresses[0], port: Number(url.port) || 443, servername, rejectUnauthorized: false, timeout: 10_000 },
            () => {
              const cert = socket.getPeerCertificate();
              const out = {
                validTo: new Date(cert.valid_to),
                authorized: socket.authorized,
                error: socket.authorizationError ? String(socket.authorizationError) : undefined,
                issuer: [cert.issuer?.O ?? cert.issuer?.CN].flat()[0],
              };
              socket.end();
              resolve(out);
            },
          );
          socket.on("timeout", () => socket.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
          socket.on("error", reject);
        },
      );
      const daysLeft = Math.floor((info.validTo.getTime() - Date.now()) / 86_400_000);
      const details = { daysLeft, validTo: info.validTo.toISOString(), issuer: info.issuer };
      if (Number.isNaN(daysLeft)) return { ok: false, message: "Server did not present a certificate" };
      if (daysLeft < 0) {
        return { ok: false, message: `SSL certificate expired ${-daysLeft} day(s) ago`, expiresAt: info.validTo, details };
      }
      if (!info.authorized) {
        return { ok: false, message: describeError({ code: info.error, message: `Certificate is not trusted (${info.error})` }), expiresAt: info.validTo, details };
      }
      return { ok: true, message: `Certificate valid, expires in ${daysLeft} day(s)`, expiresAt: info.validTo, details };
    } catch (err) {
      // An unreachable server is an uptime problem, not a certificate problem: one outage, one alert.
      if (isUnreachable(err)) return { ok: true, inconclusive: true, message: `Could not check the certificate: ${describeError(err)}` };
      return { ok: false, message: describeError(err) };
    }
  },
};
