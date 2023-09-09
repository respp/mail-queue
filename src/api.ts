import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { emails, type Email } from "./db/schema.js";

export const sendEmailBody = z.object({
  from: z.string().email(),
  to: z.string().email(),
  subject: z.string().min(1).max(998),
  html: z.string().min(1),
});

function view(e: Email) {
  return {
    id: e.id,
    status: e.status,
    to: e.to,
    subject: e.subject,
    attempts: e.attempts,
    last_error: e.lastError,
    created_at: e.createdAt,
    sent_at: e.sentAt,
  };
}

export function createApp(db: Db) {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/emails", async (c) => {
    const key = c.req.header("Idempotency-Key");
    if (!key || key.length > 256) {
      return c.json({ error: "Idempotency-Key header is required (max 256 chars)" }, 400);
    }
    const parsed = sendEmailBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid body", issues: parsed.error.issues }, 400);
    }
    const body = parsed.data;
    const requestHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");

    // One statement, no read-then-write: if two requests with the same key
    // race, the unique index picks one winner and the other gets no row back.
    const [created] = await db
      .insert(emails)
      .values({ idempotencyKey: key, requestHash, ...body })
      .onConflictDoNothing({ target: emails.idempotencyKey })
      .returning();
    if (created) return c.json(view(created), 201);

    const [existing] = await db.select().from(emails).where(eq(emails.idempotencyKey, key));
    if (!existing) return c.json({ error: "conflict, retry" }, 409);
    if (existing.requestHash !== requestHash) {
      return c.json({ error: "Idempotency-Key was already used with a different body" }, 422);
    }
    return c.json(view(existing), 200);
  });

  app.get("/emails/:id", async (c) => {
    const id = c.req.param("id");
    if (!z.string().uuid().safeParse(id).success) return c.json({ error: "not found" }, 404);
    const [email] = await db.select().from(emails).where(eq(emails.id, id));
    if (!email) return c.json({ error: "not found" }, 404);
    return c.json(view(email));
  });

  return app;
}
