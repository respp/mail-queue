import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { connect, type Db } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";

// Needs a Postgres: `docker compose up -d` locally, a service container in CI.
export function useDb() {
  const conn = connect();
  beforeAll(() => migrate(conn.pool));
  beforeEach(async () => {
    await conn.db.execute(sql`TRUNCATE emails`);
  });
  afterAll(() => conn.pool.end());
  return conn;
}

export async function enqueue(db: Db, n: number, overrides: { maxAttempts?: number } = {}) {
  const res = await db.execute(sql`
    INSERT INTO emails (idempotency_key, request_hash, from_address, to_address, subject, html, max_attempts)
    SELECT 'key-' || i, 'hash', 'app@example.com', 'user' || i || '@example.com', 'hello ' || i, '<p>hi</p>',
           ${overrides.maxAttempts ?? 5}
      FROM generate_series(1, ${n}) AS i
    RETURNING id`);
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

// Pretends time passed: makes retries due now and expires every lease.
export async function fastForward(db: Db) {
  await db.execute(sql`
    UPDATE emails SET run_at = now() - interval '1 second'
     WHERE status = 'queued'`);
  await db.execute(sql`
    UPDATE emails SET locked_until = now() - interval '1 second'
     WHERE status = 'sending'`);
}

export async function statuses(db: Db) {
  const res = await db.execute(sql`SELECT status, count(*)::int AS n FROM emails GROUP BY status`);
  return Object.fromEntries((res.rows as Array<{ status: string; n: number }>).map((r) => [r.status, r.n]));
}
