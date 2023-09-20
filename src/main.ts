import { serve } from "@hono/node-server";
import { createApp } from "./api.js";
import { connect } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { FakeMailer } from "./mailer.js";
import { runWorker } from "./worker.js";

// MODE=api, MODE=worker, or both in one process (the default, handy locally).
const mode = process.env.MODE ?? "all";
const { db, pool } = connect();
await migrate(pool);

const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
process.on("SIGTERM", () => stop.abort());

if (mode === "api" || mode === "all") {
  const port = Number(process.env.PORT ?? 3000);
  const server = serve({ fetch: createApp(db).fetch, port });
  stop.signal.addEventListener("abort", () => server.close());
  console.log(`listening on :${port}`);
}

if (mode === "worker" || mode === "all") {
  // Only the fake mailer exists for now; FAIL_RATE makes it flaky on purpose.
  const mailer = new FakeMailer({ failRate: Number(process.env.FAIL_RATE ?? 0), latencyMs: 50 });
  await runWorker(db, mailer, stop.signal);
  await pool.end();
}
