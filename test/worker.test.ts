import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FakeMailer } from "../src/mailer.js";
import { claim, markSent } from "../src/queue.js";
import { runOnce } from "../src/worker.js";
import { enqueue, fastForward, statuses, useDb } from "./helpers.js";

const { db } = useDb();

describe("worker", () => {
  it("20 workers at once never claim the same email", async () => {
    await enqueue(db, 200);
    const batches = await Promise.all(Array.from({ length: 20 }, () => claim(db, 15, 60_000)));
    const ids = batches.flat().map((e) => e.id);
    expect(ids).toHaveLength(200);
    expect(new Set(ids).size).toBe(200);
  });

  it("sends everything and marks it sent", async () => {
    await enqueue(db, 25);
    const mailer = new FakeMailer();
    while ((await runOnce(db, mailer, { batchSize: 10 })).claimed > 0);
    expect(await statuses(db)).toEqual({ sent: 25 });
    expect(mailer.delivered.size).toBe(25);
  });

  it("retries a transient failure later, with backoff", async () => {
    const [id] = await enqueue(db, 1);
    const mailer = new FakeMailer().next("fail");

    expect(await runOnce(db, mailer)).toMatchObject({ claimed: 1, retried: 1 });
    const row = (await db.execute(sql`SELECT status, attempts, run_at > now() AS later FROM emails WHERE id = ${id}`))
      .rows[0];
    expect(row).toMatchObject({ status: "queued", attempts: 1, later: true });

    // Not due yet, so nobody picks it up.
    expect((await runOnce(db, mailer)).claimed).toBe(0);

    await fastForward(db);
    expect(await runOnce(db, mailer)).toMatchObject({ claimed: 1, sent: 1 });
    expect(await statuses(db)).toEqual({ sent: 1 });
  });

  it("gives up after max attempts and leaves the email dead", async () => {
    await enqueue(db, 1, { maxAttempts: 3 });
    const mailer = new FakeMailer().next("fail", "fail", "fail");
    for (let i = 0; i < 3; i++) {
      await runOnce(db, mailer);
      await fastForward(db);
    }
    expect(await statuses(db)).toEqual({ dead: 1 });
    expect(mailer.calls).toBe(3);
    expect((await runOnce(db, mailer)).claimed).toBe(0);
  });

  it("does not retry a permanent rejection", async () => {
    await enqueue(db, 1);
    expect(await runOnce(db, new FakeMailer().next("permanent"))).toMatchObject({ dead: 1 });
  });

  it("a hung send times out and goes back to the queue", async () => {
    await enqueue(db, 1);
    const mailer = new FakeMailer().next("hang");
    expect(await runOnce(db, mailer, { sendTimeoutMs: 100 })).toMatchObject({ retried: 1 });
  });

  it("a worker that dies after sending doesn't make the user get it twice", async () => {
    const [id] = await enqueue(db, 1);
    const mailer = new FakeMailer();

    // Worker A claims and the provider accepts, then A dies before markSent.
    const [a] = await claim(db, 1, 60_000);
    await mailer.send(a!, { idempotencyKey: a!.id });

    // The lease runs out and worker B picks it up and sends again.
    await fastForward(db);
    expect(await runOnce(db, mailer)).toMatchObject({ claimed: 1, sent: 1 });

    expect(mailer.calls).toBe(2); // at least once towards the provider...
    expect(mailer.delivered.size).toBe(1); // ...but one email, thanks to the idempotency key
    expect(mailer.delivered.has(id!)).toBe(true);
  });

  it("a worker whose lease expired can't overwrite the next one", async () => {
    await enqueue(db, 1);
    const [stale] = await claim(db, 1, 60_000);
    await fastForward(db);
    const [fresh] = await claim(db, 1, 60_000);
    expect(fresh!.attempt).toBe(stale!.attempt + 1);

    expect(await markSent(db, stale!, "late")).toBe(false);
    expect(await markSent(db, fresh!, "ok")).toBe(true);
  });

  it("drains a spike with a flaky provider", async () => {
    await enqueue(db, 300, { maxAttempts: 10 });
    let seed = 42;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const mailer = new FakeMailer({ failRate: 0.3, random });

    for (let round = 0; round < 50; round++) {
      const workers = await Promise.all(Array.from({ length: 5 }, () => runOnce(db, mailer, { batchSize: 20 })));
      if (workers.every((s) => s.claimed === 0)) {
        const left = await statuses(db);
        if (!left.queued && !left.sending) break;
        await fastForward(db);
      }
    }
    expect(await statuses(db)).toEqual({ sent: 300 });
    expect(mailer.delivered.size).toBe(300);
    expect(mailer.calls).toBeGreaterThan(300);
  });
});
