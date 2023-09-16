export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
}

export interface Mailer {
  // `idempotencyKey` is the email id. If a worker dies after the provider
  // accepted the message but before we wrote "sent", the next worker sends
  // it again with the same key and the provider is the one that dedupes.
  send(email: OutgoingEmail, opts: { idempotencyKey: string }): Promise<{ id: string }>;
}

// The provider said no and asking again won't change it (bad address,
// rejected content). Goes straight to dead.
export class PermanentError extends Error {}

export interface FakeMailerOptions {
  // Probability (0..1) that a send fails with a transient error.
  failRate?: number;
  latencyMs?: number;
  random?: () => number;
}

// Stands in for an SMTP relay or an HTTP email API, for tests and local runs.
export class FakeMailer implements Mailer {
  readonly delivered = new Map<string, OutgoingEmail>();
  calls = 0;
  private script: Array<"ok" | "fail" | "permanent" | "hang"> = [];

  constructor(private opts: FakeMailerOptions = {}) {}

  // Forces the outcome of the next calls, in order, before falling back to failRate.
  next(...outcomes: Array<"ok" | "fail" | "permanent" | "hang">) {
    this.script.push(...outcomes);
    return this;
  }

  async send(email: OutgoingEmail, { idempotencyKey }: { idempotencyKey: string }) {
    this.calls++;
    if (this.opts.latencyMs) await sleep(this.opts.latencyMs);
    const outcome = this.script.shift();
    if (outcome === "hang") return new Promise<never>(() => {});
    if (outcome === "permanent") throw new PermanentError("550 mailbox does not exist");
    const random = this.opts.random ?? Math.random;
    if (outcome === "fail" || (!outcome && random() < (this.opts.failRate ?? 0))) {
      throw new Error("421 service not available, try again later");
    }
    if (!this.delivered.has(idempotencyKey)) this.delivered.set(idempotencyKey, email);
    return { id: `fake-${idempotencyKey}` };
  }
}

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
