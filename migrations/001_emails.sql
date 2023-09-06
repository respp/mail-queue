CREATE TYPE email_status AS ENUM ('queued', 'sending', 'sent', 'dead');

CREATE TABLE emails (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key     text NOT NULL UNIQUE,
    -- sha256 of the request body, to reject a reused key with a different payload
    request_hash        text NOT NULL,
    from_address        text NOT NULL,
    to_address          text NOT NULL,
    subject             text NOT NULL,
    html                text NOT NULL,
    status              email_status NOT NULL DEFAULT 'queued',
    attempts            integer NOT NULL DEFAULT 0,
    max_attempts        integer NOT NULL DEFAULT 5,
    run_at              timestamptz NOT NULL DEFAULT now(),
    locked_until        timestamptz,
    last_error          text,
    provider_message_id text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    sent_at             timestamptz
);

-- Only rows a worker could pick up. Sent and dead rows pile up forever and
-- would make the claim query scan them for nothing.
CREATE INDEX emails_ready_idx ON emails (run_at) WHERE status IN ('queued', 'sending');
