# Architectural Decisions (ADRs)

## ADR-001: PostgreSQL + Spring JDBC instead of JPA/Kafka
- **Decision:** Use PostgreSQL as the single source of truth via Spring JDBC (`JdbcTemplate`).
- **Alternative:** Spring Data JPA / Hibernate or Kafka + separate consumer service.
- **Trade-off:** Writing explicit SQL requires slightly more boilerplate, but keeps `FOR UPDATE SKIP LOCKED`, partial indexes, `RETURNING`, and `fencing_token` predicates 100% transparent and interview-defendable. Skipping Kafka avoids extra operational complexity until throughput measurements show PostgreSQL polling is the bottleneck.

## ADR-002: Fencing Tokens for Stale Worker Protection
- **Decision:** Increment a monotonic `fencing_token BIGINT` on every claim, lease expiration, cancel, and replay; require `AND fencing_token = ?` on heartbeat renewals, success commits, retries, and dead-letter updates.
- **Alternative:** Trust lease owner ID alone (`WHERE lease_owner = ?`).
- **Trade-off:** Checking only `lease_owner` fails if the same worker ID restarts and reclaims its own job after a GC pause. `fencing_token` defeats stale writes across both restarts and split-brain pauses.

## ADR-003: Fail-Open Redis Acceleration
- **Decision:** Use Redis only for pub/sub worker wake-up hints and fixed-window API rate limiting, catching all Redis exceptions and falling back to PostgreSQL polling / bypassing rate limits.
- **Alternative:** Fail-closed Redis rate limiting and storing job queues in Redis lists.
- **Trade-off:** During a Redis outage, API rate limits relax temporarily and job pickup latency rises up to `poll-interval-ms`, but zero jobs are lost and correctness stays intact.

## ADR-004: Decoupled React + TypeScript Console
- **Decision:** Serve a React + Vite + Tailwind CSS + Recharts console communicating purely via `/api/v1/*` REST APIs.
- **Alternative:** Server-rendered Thymeleaf templates.
- **Trade-off:** Adds a Node build step in CI/Docker, but cleanly decouples UI from backend API contracts and provides sharper debugging workflows (live DAG visualization, throughput/latency charts, job timelines).
