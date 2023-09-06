import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export type Db = NodePgDatabase<typeof schema>;

export const DEFAULT_DATABASE_URL = "postgres://postgres:postgres@localhost:5433/mail_queue";

export function connect(url = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL) {
  const pool = new pg.Pool({ connectionString: url, max: 20 });
  const db: Db = drizzle(pool, { schema });
  return { db, pool };
}
