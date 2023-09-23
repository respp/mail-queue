import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/api.js";
import { useDb } from "./helpers.js";

const { db } = useDb();
const app = createApp(db);

const body = { from: "app@example.com", to: "ana@example.com", subject: "Welcome", html: "<p>hi</p>" };

function post(key: string | null, payload: unknown = body) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["Idempotency-Key"] = key;
  return app.request("/emails", { method: "POST", headers, body: JSON.stringify(payload) });
}

async function count() {
  const res = await db.execute(sql`SELECT count(*)::int AS n FROM emails`);
  return (res.rows[0] as { n: number }).n;
}

describe("POST /emails", () => {
  it("queues an email", async () => {
    const res = await post("k1");
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.status).toBe("queued");

    const got = await app.request(`/emails/${json.id}`);
    expect((await got.json()).id).toBe(json.id);
  });

  it("returns the same email when the key is repeated", async () => {
    const first = await (await post("k1")).json();
    const again = await post("k1");
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(first.id);
    expect(await count()).toBe(1);
  });

  it("creates one row when the same key arrives 20 times at once", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => post("burst")));
    const ids = new Set(await Promise.all(results.map(async (r) => (await r.json()).id)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(ids.size).toBe(1);
    expect(await count()).toBe(1);
  });

  it("rejects a reused key with a different body", async () => {
    await post("k1");
    const res = await post("k1", { ...body, subject: "Something else" });
    expect(res.status).toBe(422);
    expect(await count()).toBe(1);
  });

  it("requires the key and a valid body", async () => {
    expect((await post(null)).status).toBe(400);
    expect((await post("k2", { ...body, to: "not-an-email" })).status).toBe(400);
    expect(await count()).toBe(0);
  });
});
