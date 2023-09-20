import type { Db } from "./db/client.js";
import { PermanentError, sleep, type Mailer } from "./mailer.js";
import { claim, markFailed, markSent, type ClaimedEmail } from "./queue.js";

export interface WorkerOptions {
  batchSize: number;
  leaseMs: number;
  // Has to be shorter than the lease, or a slow send could still be running
  // when another worker takes the same email.
  sendTimeoutMs: number;
  pollMs: number;
}

export const defaultWorkerOptions: WorkerOptions = {
  batchSize: 10,
  leaseMs: 60_000,
  sendTimeoutMs: 20_000,
  pollMs: 500,
};

export interface BatchStats {
  claimed: number;
  sent: number;
  retried: number;
  dead: number;
  lost: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`send timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function process(db: Db, mailer: Mailer, e: ClaimedEmail, opts: WorkerOptions, stats: BatchStats) {
  try {
    const { from, to, subject, html } = e;
    const res = await withTimeout(mailer.send({ from, to, subject, html }, { idempotencyKey: e.id }), opts.sendTimeoutMs);
    if (await markSent(db, e, res.id)) stats.sent++;
    else stats.lost++;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const outcome = await markFailed(db, e, message, { permanent: err instanceof PermanentError });
    if (outcome === "retry") stats.retried++;
    else if (outcome === "dead") stats.dead++;
    else stats.lost++;
  }
}

export async function runOnce(db: Db, mailer: Mailer, opts: Partial<WorkerOptions> = {}): Promise<BatchStats> {
  const o = { ...defaultWorkerOptions, ...opts };
  const batch = await claim(db, o.batchSize, o.leaseMs);
  const stats: BatchStats = { claimed: batch.length, sent: 0, retried: 0, dead: 0, lost: 0 };
  await Promise.all(batch.map((e) => process(db, mailer, e, o, stats)));
  return stats;
}

// Polls until `signal` aborts. When a batch comes back full it goes again
// right away instead of sleeping, so a spike drains as fast as the workers can.
export async function runWorker(db: Db, mailer: Mailer, signal: AbortSignal, opts: Partial<WorkerOptions> = {}) {
  const o = { ...defaultWorkerOptions, ...opts };
  while (!signal.aborted) {
    try {
      const stats = await runOnce(db, mailer, o);
      if (stats.claimed > 0) console.log(JSON.stringify({ msg: "batch", ...stats }));
      if (stats.claimed < o.batchSize) await sleep(o.pollMs);
    } catch (err) {
      console.error(JSON.stringify({ msg: "worker error", error: String(err) }));
      await sleep(o.pollMs);
    }
  }
}
