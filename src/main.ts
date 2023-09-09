import { serve } from "@hono/node-server";
import { createApp } from "./api.js";
import { connect } from "./db/client.js";
import { migrate } from "./db/migrate.js";

const { db, pool } = connect();
await migrate(pool);

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: createApp(db).fetch, port });
console.log(`listening on :${port}`);
