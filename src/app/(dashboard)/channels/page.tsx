import { asc, desc, eq, inArray } from "drizzle-orm";
import { requireUser } from "@/auth";
import { Card, Flash, buttonClass, dangerButtonClass, formatDate, inputClass, secondaryButtonClass } from "@/components/ui";
import { getDb } from "@/db";
import { alertChannels, notifications } from "@/db/schema";
import { decrypt, mask } from "@/lib/crypto";
import { getOrgId } from "@/lib/sites";
import { addChannelAction, deleteChannelAction, testChannelAction } from "../../actions";

export const metadata = { title: "Alert channels" };

const TYPES: [string, string][] = [
  ["email", "Email — address"],
  ["slack", "Slack — incoming webhook URL"],
  ["discord", "Discord — webhook URL"],
  ["webhook", "Webhook — any https URL (JSON POST)"],
  ["sms", "SMS — phone number (+country code)"],
  ["whatsapp", "WhatsApp — phone number (+country code)"],
];

const safeMask = (encrypted: string) => {
  try {
    return mask(decrypt(encrypted));
  } catch {
    return "unreadable (encryption key changed)";
  }
};

export default async function ChannelsPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  await requireUser();
  const { error, notice } = await searchParams;
  const db = await getDb();
  const channels = await db.select().from(alertChannels).where(eq(alertChannels.organizationId, await getOrgId(db))).orderBy(asc(alertChannels.name));
  const log = channels.length
    ? await db.select().from(notifications).where(inArray(notifications.channelId, channels.map((c) => c.id))).orderBy(desc(notifications.sentAt)).limit(15)
    : [];
  const nameOf = (id: string) => channels.find((c) => c.id === id)?.name ?? "";
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Alert channels</h1>
        <p className="text-sm text-zinc-600">Where alerts go when a site has a problem and when it recovers.</p>
      </div>
      <Flash error={error} notice={notice} />

      {channels.length > 0 && (
        <Card>
          <ul className="-my-3 divide-y divide-zinc-100 text-sm">
            {channels.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{c.name}</span> <span className="text-xs uppercase text-zinc-500">{c.type}</span>
                  <div className="truncate text-xs text-zinc-500">{safeMask(c.targetEncrypted)}</div>
                </div>
                <form action={testChannelAction.bind(null, c.id)}><button className={secondaryButtonClass}>Send test</button></form>
                <form action={deleteChannelAction.bind(null, c.id)}><button className={dangerButtonClass}>Remove</button></form>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Add a channel">
        <form action={addChannelAction} className="grid gap-3 text-sm sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
          <label className="flex flex-col gap-1">Name<input name="name" placeholder="Ops team" className={inputClass} /></label>
          <label className="flex flex-col gap-1">
            Type
            <select name="type" className={inputClass}>{TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          </label>
          <label className="flex flex-col gap-1">Destination<input name="target" required placeholder="alerts@company.com, https://hooks…, or +919876543210" className={inputClass} /></label>
          <button className={buttonClass}>Add</button>
        </form>
      </Card>

      {log.length > 0 && (
        <Card title="Recent deliveries">
          <ul className="-my-2 divide-y divide-zinc-100 text-sm">
            {log.map((n) => (
              <li key={n.id} className="flex flex-wrap gap-x-4 py-2">
                <span className={n.ok ? "text-emerald-700" : "text-red-700"}>{n.ok ? "Sent" : "Failed"}</span>
                <span>{nameOf(n.channelId)}</span>
                <span className="text-zinc-500">{n.kind}</span>
                <span className="min-w-0 flex-1 truncate text-zinc-500">{n.error}</span>
                <span className="text-xs text-zinc-500">{formatDate(n.sentAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
