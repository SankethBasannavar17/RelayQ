-- RelayQ core schema.
-- PostgreSQL is the single source of truth; Redis is strictly optional acceleration.

CREATE TABLE workflows (
    id              UUID PRIMARY KEY,
    name            VARCHAR(120) NOT NULL,
    status          VARCHAR(32)  NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
    idempotency_key VARCHAR(128) UNIQUE,
    payload_hash    CHAR(64)     NOT NULL,
    total_steps     INT          NOT NULL CHECK (total_steps > 0),
    completed_steps INT          NOT NULL DEFAULT 0,
    failed_steps    INT          NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ
);

CREATE TABLE jobs (
    id               UUID PRIMARY KEY,
    workflow_id      UUID         REFERENCES workflows(id) ON DELETE CASCADE,
    step_key         VARCHAR(80),
    type             VARCHAR(64)  NOT NULL CHECK (type IN ('ECHO', 'SLEEP', 'FAIL_THEN_SUCCEED', 'CHARGE_PAYMENT', 'RESERVE_INVENTORY', 'SEND_RECEIPT')),
    status           VARCHAR(32)  NOT NULL CHECK (status IN ('BLOCKED', 'PENDING', 'RUNNING', 'RETRY_SCHEDULED', 'SUCCEEDED', 'DEAD_LETTER', 'CANCELLED')),
    payload          JSONB        NOT NULL DEFAULT '{}'::jsonb,
    result           JSONB,
    priority         INT          NOT NULL DEFAULT 0,
    attempt          INT          NOT NULL DEFAULT 0,
    max_attempts     INT          NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
    available_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    lease_owner      VARCHAR(120),
    lease_token      UUID,
    lease_expires_at TIMESTAMPTZ,
    fencing_token    BIGINT       NOT NULL DEFAULT 0,
    idempotency_key  VARCHAR(128) UNIQUE,
    payload_hash     CHAR(64)     NOT NULL,
    last_error       TEXT,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    started_at       TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    completed_at     TIMESTAMPTZ,
    CONSTRAINT uq_workflow_step UNIQUE (workflow_id, step_key)
);

-- Hot-path index for independent workers using FOR UPDATE SKIP LOCKED
CREATE INDEX idx_jobs_claimable
    ON jobs (priority DESC, available_at ASC, created_at ASC)
    WHERE status IN ('PENDING', 'RETRY_SCHEDULED');

-- Index for the expired-lease reaper
CREATE INDEX idx_jobs_expired_leases
    ON jobs (lease_expires_at ASC)
    WHERE status = 'RUNNING';

-- Index for dead-letter queue listing and inspection
CREATE INDEX idx_jobs_dlq
    ON jobs (updated_at DESC)
    WHERE status = 'DEAD_LETTER';

CREATE INDEX idx_jobs_workflow
    ON jobs (workflow_id)
    WHERE workflow_id IS NOT NULL;

CREATE TABLE job_dependencies (
    job_id            UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    depends_on_job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    PRIMARY KEY (job_id, depends_on_job_id),
    CHECK (job_id <> depends_on_job_id)
);

CREATE INDEX idx_job_deps_parent
    ON job_dependencies (depends_on_job_id);

CREATE TABLE job_events (
    id            BIGSERIAL PRIMARY KEY,
    job_id        UUID        NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    event_type    VARCHAR(48) NOT NULL,
    from_status   VARCHAR(32),
    to_status     VARCHAR(32),
    worker_id     VARCHAR(120),
    fencing_token BIGINT,
    attempt       INT,
    detail        TEXT        NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_job_events_job_created
    ON job_events (job_id, created_at ASC, id ASC);

CREATE TABLE workers (
    id                VARCHAR(120) PRIMARY KEY,
    state             VARCHAR(24)  NOT NULL CHECK (state IN ('ONLINE', 'DRAINING', 'STOPPED')),
    concurrency       INT          NOT NULL,
    claimed_count     BIGINT       NOT NULL DEFAULT 0,
    completed_count   BIGINT       NOT NULL DEFAULT 0,
    fenced_count      BIGINT       NOT NULL DEFAULT 0,
    last_heartbeat_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    started_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Side-effect idempotency ledger demonstrated by FakePaymentService
CREATE TABLE payment_ledger (
    id              UUID PRIMARY KEY,
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    job_id          UUID         REFERENCES jobs(id) ON DELETE SET NULL,
    fencing_token   BIGINT,
    customer_id     VARCHAR(120) NOT NULL,
    amount_cents    INT          NOT NULL CHECK (amount_cents > 0),
    currency        CHAR(3)      NOT NULL DEFAULT 'USD',
    status          VARCHAR(24)  NOT NULL DEFAULT 'CHARGED',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
