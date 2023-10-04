# mail-queue

A small email queue on Postgres, written in TypeScript with Hono, Drizzle and Zod.

You `POST /emails` with an `Idempotency-Key`, the API stores the email in a
Postgres table, and workers take emails from that table, send them through a
`Mailer`, and retry with backoff when the send fails. The table is the queue:
there is no Redis or broker.

It is built around the things that go wrong in a queue:

- the client retries the same request (or sends it twice at the same time);
- many workers poll at once and must not take the same email;
- the provider fails for a while, or hangs;
- a worker dies in the middle of a send.

This is a portfolio project, small on purpose. The only `Mailer` is a fake one,
so it runs and passes its tests with nothing but Postgres.

## How it works

```
 client
   |  POST /emails   Idempotency-Key: welcome-ana-1
   v
 Hono API ── INSERT ... ON CONFLICT (idempotency_key) DO NOTHING
   |
   v
 emails table   queued -> sending -> sent
                   ^         |
                   |  fail   |  attempts == max_attempts or permanent error
                   +---------+-------------------> dead
   ^
   |  UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)
 workers (N processes) ── Mailer.send(email, { idempotencyKey: email.id })
```

| File | What it does |
|---|---|
| `migrations/001_emails.sql` | The table, the status enum and a partial index for due rows |
| `src/api.ts` | `POST /emails` and `GET /emails/:id` |
| `src/queue.ts` | `claim`, `markSent`, `markFailed`: every query that moves an email between states |
| `src/worker.ts` | Claims a batch, sends with a timeout, records the result; the polling loop |
| `src/backoff.ts` | Exponential backoff with jitter |
| `src/mailer.ts` | The `Mailer` interface and `FakeMailer` (can fail, hang or reject on demand) |

## Run it

Needs Node 18+ and Docker.

```sh
docker compose up -d     # Postgres on localhost:5433
npm install
npm start                # API on :3000 and a worker in the same process
```

`MODE=api` or `MODE=worker` runs only one side, so you can start several
workers. `FAIL_RATE=0.5` makes the fake mailer fail half of the sends.
`DATABASE_URL` overrides the default connection string.

```sh
curl -s localhost:3000/emails \
  -H 'Idempotency-Key: welcome-ana-1' \
  -H 'Content-Type: application/json' \
  -d '{"from":"app@example.com","to":"ana@example.com","subject":"Welcome","html":"<p>hi</p>"}'
```

```json
{"id":"441cb458-...","status":"queued","to":"ana@example.com","subject":"Welcome","attempts":0,...}
```

The same request again returns `200` with the same `id` (and by then probably
`"status":"sent"`). The same key with a different body returns `422`.

## Tests

```sh
docker compose up -d
npm run typecheck
npm test
```

The tests run against the real Postgres, not a mock, because the guarantees
live in the SQL. They cover:

- 20 identical `POST`s at the same time create one row;
- 20 workers claiming at once from 200 emails never get the same one;
- a transient failure goes back to the queue with a later `run_at`, and is not
  picked up before that;
- after `max_attempts` the email is `dead` and nobody claims it again; a
  permanent rejection goes to `dead` on the first try;
- a send that hangs times out and is retried;
- a worker that dies after the provider accepted the email: the next worker
  sends again, and the provider gets the same idempotency key, so the user gets
  one email;
- a worker whose lease expired can't mark the email as sent over the next one;
- 300 emails with a provider that fails 30% of the time all end up `sent`.

## Design decisions

- **Postgres as the queue.** `FOR UPDATE SKIP LOCKED` gives many workers a
  safe way to split the work, and the email and its state live in one row, so
  there is no "saved in the database but never published" gap. The cost is
  that workers poll, and throughput is limited by one table.
- **Leases, not long transactions.** A claim is a short `UPDATE` that sets
  `locked_until`. The send happens outside any transaction. If the worker dies,
  the lease expires and another worker takes the email.
- **The attempt number is a fencing token.** `claim` increments `attempts` and
  the worker keeps that number; `markSent` and `markFailed` only apply
  `WHERE attempts = <mine>`. A slow worker that lost its lease gets `false` back
  instead of overwriting the newer attempt.
- **At least once towards the provider.** There is no way to make "send" and
  "write sent" atomic. The email id goes to the provider as an idempotency key,
  so a second send after a crash is deduplicated there. `sendTimeoutMs` (20 s) is
  kept well below the lease (60 s) so a slow send doesn't overlap with the next
  worker.
- **Idempotency in one statement.** `INSERT ... ON CONFLICT DO NOTHING
  RETURNING` decides the winner in the database; a read-then-insert would let
  two concurrent requests both insert. The body hash catches a reused key with
  a different payload.
- **Plain SQL migrations.** `migrations/*.sql` is the schema; Drizzle is used
  for typed queries, and raw `sql` where the query matters (the claim).

## What is missing

No real provider (SMTP or HTTP), no API auth, no metrics, and no cleanup of old `sent` rows.

## License

MIT
