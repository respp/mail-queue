import { sql } from "drizzle-orm";
import { backoffMs, defaultBackoff, type BackoffOptions } from "./backoff.js";
import type { Db } from "./db/client.js";

export interface ClaimedEmail {
  id: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  // The attempt number this worker owns. Every later write checks it, so a
  // worker whose lease ran out can't overwrite the work of the next one.
  attempt: number;
  maxAttempts: number;
}

interface Row {
  id: string;
  from_address: string;
  to_address: string;
  subject: string;
  html: string;
  attempts: number;
  max_attempts: number;
}

// Takes up to `limit` emails that are due, or that were being sent by a
// worker whose lease expired (it crashed or hung). SKIP LOCKED lets many
// workers run this at once without waiting on each other or taking the
// same row.
export async function claim(db: Db, limit: number, leaseMs: number): Promise<ClaimedEmail[]> {
  const res = await db.execute(sql`
    UPDATE emails
       SET status = 'sending',
           attempts = attempts + 1,
           locked_until = now() + ${leaseMs} * interval '1 millisecond'
     WHERE id IN (
           SELECT id FROM emails
            WHERE (status = 'queued' AND run_at <= now())
               OR (status = 'sending' AND locked_until < now())
            ORDER BY run_at
            LIMIT ${limit}
              FOR UPDATE SKIP LOCKED)
    RETURNING id, from_address, to_address, subject, html, attempts, max_attempts`);
  return (res.rows as unknown as Row[]).map((r) => ({
    id: r.id,
    from: r.from_address,
    to: r.to_address,
    subject: r.subject,
    html: r.html,
    attempt: r.attempts,
    maxAttempts: r.max_attempts,
  }));
}

// Returns false if this worker no longer owns the email (lease expired and
// someone else claimed it).
export async function markSent(db: Db, e: ClaimedEmail, providerMessageId: string): Promise<boolean> {
  const res = await db.execute(sql`
    UPDATE emails
       SET status = 'sent', sent_at = now(), locked_until = NULL,
           provider_message_id = ${providerMessageId}, last_error = NULL
     WHERE id = ${e.id} AND status = 'sending' AND attempts = ${e.attempt}`);
  return res.rowCount === 1;
}

export type FailOutcome = "retry" | "dead" | "lost";

export async function markFailed(
  db: Db,
  e: ClaimedEmail,
  error: string,
  opts: { permanent?: boolean; backoff?: BackoffOptions } = {},
): Promise<FailOutcome> {
  const dead = opts.permanent || e.attempt >= e.maxAttempts;
  const delay = dead ? 0 : backoffMs(e.attempt, opts.backoff ?? defaultBackoff);
  const res = await db.execute(sql`
    UPDATE emails
       SET status = ${dead ? "dead" : "queued"}::email_status,
           run_at = now() + ${delay} * interval '1 millisecond',
           locked_until = NULL,
           last_error = ${error.slice(0, 500)}
     WHERE id = ${e.id} AND status = 'sending' AND attempts = ${e.attempt}`);
  if (res.rowCount !== 1) return "lost";
  return dead ? "dead" : "retry";
}
