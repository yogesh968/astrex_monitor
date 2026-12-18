import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// ---------- Accounts ----------

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// users / accounts / sessions / verification_tokens follow the Auth.js adapter shape.
export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").unique(),
  emailVerified: timestamp("email_verified", { mode: "date" }),
  image: text("image"),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

export const memberships = pgTable(
  "memberships",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.organizationId] })],
);

// ---------- Monitoring ----------

export const sites = pgTable("sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  statusPageSlug: text("status_page_slug").notNull().unique(),
  statusPagePublic: boolean("status_page_public").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const monitors = pgTable(
  "monitors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // uptime | ssl | domain | page | performance
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    intervalSeconds: integer("interval_seconds").notNull(),
    nextRunAt: ts("next_run_at").notNull().defaultNow(),
    enabled: boolean("enabled").notNull().default(true),
    status: text("status").notNull().default("unknown"), // unknown | up | down
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastCheckedAt: ts("last_checked_at"),
    lastMessage: text("last_message"),
  },
  (t) => [
    index("monitors_due_idx").on(t.enabled, t.nextRunAt),
    uniqueIndex("monitors_site_type_idx").on(t.siteId, t.type),
  ],
);

export const checkResults = pgTable(
  "check_results",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    checkedAt: ts("checked_at").notNull().defaultNow(),
    ok: boolean("ok").notNull(),
    inconclusive: boolean("inconclusive").notNull().default(false),
    responseTimeMs: integer("response_time_ms"),
    statusCode: integer("status_code"),
    message: text("message").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
  },
  (t) => [index("check_results_monitor_time_idx").on(t.monitorId, t.checkedAt)],
);

export const dailyRollups = pgTable(
  "daily_rollups",
  {
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    total: integer("total").notNull(),
    okCount: integer("ok_count").notNull(),
    avgResponseMs: integer("avg_response_ms"),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.day] })],
);

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    monitorId: uuid("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    openedAt: ts("opened_at").notNull().defaultNow(),
    closedAt: ts("closed_at"),
    cause: text("cause").notNull(),
  },
  (t) => [index("incidents_monitor_idx").on(t.monitorId, t.openedAt)],
);

// ---------- Alerting ----------

export const alertChannels = pgTable("alert_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // email | slack | discord | webhook | sms | whatsapp
  name: text("name").notNull(),
  // Encrypted target: email address, webhook URL or phone number.
  targetEncrypted: text("target_encrypted").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const siteAlertChannels = pgTable(
  "site_alert_channels",
  {
    siteId: uuid("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => alertChannels.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.channelId] })],
);

export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => alertChannels.id, { onDelete: "cascade" }),
    monitorId: uuid("monitor_id").references(() => monitors.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // down | recovered | warning | test
    // The same key is never sent twice on one channel.
    dedupeKey: text("dedupe_key").notNull(),
    sentAt: ts("sent_at").notNull().defaultNow(),
    ok: boolean("ok").notNull().default(true),
    error: text("error"),
  },
  (t) => [uniqueIndex("notifications_dedupe_idx").on(t.channelId, t.dedupeKey)],
);

export type Site = typeof sites.$inferSelect;
export type Monitor = typeof monitors.$inferSelect;
export type Incident = typeof incidents.$inferSelect;
export type AlertChannel = typeof alertChannels.$inferSelect;
