import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { alertChannels, notifications, siteAlertChannels } from "@/db/schema";
import { decrypt } from "../crypto";
import { sendToChannel, type AlertMessage } from "./senders";

export type { AlertMessage };

export interface Alert extends AlertMessage {
  siteId: string;
  monitorId?: string;
  /** An alert with the same key is sent at most once per channel. */
  dedupeKey: string;
}

export type Notifier = (db: DB, alert: Alert) => Promise<void>;

/** Sends an alert to every enabled channel linked to the site and logs each delivery. */
export const sendAlert: Notifier = async (db, alert) => {
  const channels = await db
    .select({ id: alertChannels.id, type: alertChannels.type, target: alertChannels.targetEncrypted })
    .from(siteAlertChannels)
    .innerJoin(alertChannels, eq(alertChannels.id, siteAlertChannels.channelId))
    .where(and(eq(siteAlertChannels.siteId, alert.siteId), eq(alertChannels.enabled, true)));

  await Promise.all(
    channels.map(async (channel) => {
      // Claim the dedupe key first; if the row already exists another run has sent this alert.
      const [claimed] = await db
        .insert(notifications)
        .values({ channelId: channel.id, monitorId: alert.monitorId, kind: alert.kind, dedupeKey: alert.dedupeKey })
        .onConflictDoNothing()
        .returning({ id: notifications.id });
      if (!claimed) return;
      try {
        await sendToChannel(channel.type, decrypt(channel.target), alert);
      } catch (err) {
        await db
          .update(notifications)
          .set({ ok: false, error: String((err as Error).message).slice(0, 500) })
          .where(eq(notifications.id, claimed.id));
      }
    }),
  );
};

export function appUrl(path = ""): string | undefined {
  const base =
    process.env.APP_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);
  return base ? base.replace(/\/$/, "") + path : undefined;
}
