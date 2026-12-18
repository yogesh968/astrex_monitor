import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;

const MIGRATIONS = path.join(process.cwd(), "drizzle");

async function connect(): Promise<DB> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    return drizzle(postgres(url, { max: 5, prepare: false }), { schema }) as unknown as DB;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is not set");
  }
  // Local development without a database server: an embedded Postgres stored on disk.
  return createLocalDb(path.join(process.cwd(), ".data", "pglite"));
}

/** Embedded Postgres (PGlite) with migrations applied. Used for local dev and tests. */
export async function createLocalDb(dataDir?: string): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (dataDir) {
    const fs = await import("node:fs");
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  }
  const db = drizzle(new PGlite(dataDir), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as DB;
}

const globalForDb = globalThis as unknown as { astrexDb?: Promise<DB> };

export function getDb(): Promise<DB> {
  globalForDb.astrexDb ??= connect();
  return globalForDb.astrexDb;
}

export { schema };
