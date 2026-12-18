import { safeFetch } from "../checks/safe-url";

export const CHANNEL_TYPES = ["email", "slack", "discord", "webhook", "sms", "whatsapp"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export interface AlertMessage {
  kind: "down" | "recovered" | "warning" | "test";
  title: string;
  body: string;
  siteName: string;
  siteUrl: string;
  checkType?: string;
  link?: string;
}

const ICON = { down: "🔴", recovered: "🟢", warning: "🟠", test: "🔔" } as const;
const text = (m: AlertMessage) => `${ICON[m.kind]} ${m.title}\n${m.body}${m.link ? `\n${m.link}` : ""}`;

async function expectOk(res: { ok: boolean; status: number; text(): Promise<string> }, service: string) {
  if (!res.ok) throw new Error(`${service} answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendEmail(to: string, m: AlertMessage) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) throw new Error("Email is not configured (RESEND_API_KEY and EMAIL_FROM)");
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from,
      to,
      subject: `${ICON[m.kind]} ${m.title}`,
      text: `${m.body}\n\nSite: ${m.siteUrl}${m.link ? `\nDetails: ${m.link}` : ""}`,
      html: `<h2>${esc(m.title)}</h2><p>${esc(m.body)}</p><p>Site: <a href="${esc(m.siteUrl)}">${esc(m.siteUrl)}</a></p>${m.link ? `<p><a href="${esc(m.link)}">Open in Astrex Monitor</a></p>` : ""}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  await expectOk(res, "Resend");
}

async function postJson(url: string, payload: unknown, service: string) {
  // Webhook URLs come from users, so they go through the same SSRF guard as monitored sites.
  const res = await safeFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 15_000,
    maxRedirects: 0,
  });
  await expectOk(res, service);
}

async function sendTwilio(to: string, m: AlertMessage, whatsapp: boolean) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = whatsapp ? process.env.TWILIO_WHATSAPP_FROM : process.env.TWILIO_SMS_FROM;
  if (!sid || !token || !from) {
    throw new Error(`Twilio is not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, ${whatsapp ? "TWILIO_WHATSAPP_FROM" : "TWILIO_SMS_FROM"})`);
  }
  const prefix = whatsapp ? "whatsapp:" : "";
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}` },
    body: new URLSearchParams({ To: prefix + to, From: prefix + from, Body: text(m).slice(0, 1500) }),
    signal: AbortSignal.timeout(15_000),
  });
  await expectOk(res, "Twilio");
}

export async function sendToChannel(type: string, target: string, m: AlertMessage): Promise<void> {
  switch (type as ChannelType) {
    case "email":
      return sendEmail(target, m);
    case "slack":
      return postJson(target, { text: text(m) }, "Slack");
    case "discord":
      return postJson(target, { content: text(m).slice(0, 1900) }, "Discord");
    case "webhook":
      return postJson(target, { event: m.kind, ...m, sentAt: new Date().toISOString() }, "Webhook");
    case "sms":
      return sendTwilio(target, m, false);
    case "whatsapp":
      return sendTwilio(target, m, true);
    default:
      throw new Error(`Unknown channel type: ${type}`);
  }
}

/** Validates what a user typed as the destination for a channel. Returns an error message or null. */
export function validateTarget(type: string, target: string): string | null {
  switch (type as ChannelType) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) ? null : "Enter a valid email address";
    case "slack":
    case "discord":
    case "webhook":
      return /^https:\/\/\S+$/.test(target) ? null : "Enter an https:// webhook URL";
    case "sms":
    case "whatsapp":
      return /^\+[1-9]\d{6,14}$/.test(target) ? null : "Enter the phone number in international format, e.g. +919876543210";
    default:
      return "Unknown channel type";
  }
}
