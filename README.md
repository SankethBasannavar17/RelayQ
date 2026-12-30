# RelayQ — Fault-Tolerant Distributed Workflow Engine

RelayQ is a production-style distributed job queue and multi-step DAG workflow engine built with **Java 21 + Spring Boot 4.2.1** (PostgreSQL as the single source of truth, optional fail-open Redis) and a **React + TypeScript + Vite + Tailwind CSS + Recharts** developer console.

## Tech Stack

| Layer | Technology |
|---|---|
| **Backend Core** | Java 21, Spring Boot 4.2.1 (`webmvc`, `validation`, `security`, `actuator`, `jdbc`, `flyway`, `data-redis`) |
| **Build** | Maven (`backend/pom.xml`, wrapper properties pinned to Maven 3.9.9) |
| **Database & Migrations** | PostgreSQL 17 with **Spring JDBC** (explicit locking SQL), Flyway (`V1__init_relayq_schema.sql`) |
| **Signalling & Rate Limiting** | Redis 7 (Spring Data Redis) — strictly fail-open; system remains correct when Redis is down |
| **Frontend Console** | React 19, TypeScript, Vite, Tailwind CSS 4, Recharts 3 |
| **API Docs** | OpenAPI 3 via `springdoc-openapi-starter-webmvc-ui` 3.3.1 (`/swagger-ui.html`) |
| **Observability** | SLF4J native JSON structured logs (`ecs`), Micrometer + Prometheus (`/actuator/prometheus`), graceful shutdown |
| **Testing** | JUnit 5, AssertJ, Mockito, Testcontainers 2.0.5 (`postgres:17-alpine`), Awaitility 4.4.1 |
| **Load Testing** | k6 (`k6/load.js`) |
| **Containers & CI** | Docker, Docker Compose, GitHub Actions (`.github/workflows/ci.yml`) |
| **Explicitly Excluded** | Kafka, Kubernetes (not justified until measurements require them) |

## Architecture

```mermaid
flowchart LR
  UI[React + TS + Recharts Console] --> API[Spring Boot REST API]
  API --> SEC[X-API-Key Filter + RequestId MDC]
  SEC --> RL[Redis Rate Limiter - Fail Open]
  SEC --> DB[(PostgreSQL 17 - Source of Truth)]
  API -. publish wake-up .-> REDIS[(Redis 7 Pub/Sub)]
  W1[Worker 1: FOR UPDATE SKIP LOCKED] --> DB
  W2[Worker 2: FOR UPDATE SKIP LOCKED] --> DB
  W1 -. heartbeats & fencing_token .-> DB
  W2 -. heartbeats & fencing_token .-> DB
  W1 --> PAY[Payment Ledger - UNIQUE idempotency_key]
```

## Core Guarantees & Honest Limits

RelayQ **does not** claim exactly-once execution. It provides **at-least-once delivery** with:
1. **Atomic claiming (`FOR UPDATE SKIP LOCKED`)** so concurrent workers never claim the same row simultaneously.
2. **Leases, heartbeats, and monotonic `fencing_token`** so if a worker crashes (`SIGKILL`) or freezes past its lease, the reaper reclaims the job and bumps `fencing_token`, blocking the stale worker from committing late.
3. **Exponential backoff + full jitter** to prevent thundering-herd retry storms, plus a Dead-Letter Queue (DLQ) with manual replay.
4. **Submission & side-effect idempotency**: `UNIQUE (idempotency_key)` on both `jobs`/`workflows` and `payment_ledger`.

**Where duplicates can still happen:** calling an external API that does not honor an idempotency key, sending random keys per retry, or replaying a DLQ job after key retention expires.

## One-Command Local Setup (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

Services started:
- **Console UI:** `http://localhost:5173`
- **Spring Boot API:** `http://localhost:8080/api/v1/*` (header `X-API-Key: relayq-local-dev-key`)
- **Swagger UI:** `http://localhost:8080/swagger-ui.html`
- **Prometheus Metrics:** `http://localhost:8080/actuator/prometheus`
- **Health Probe:** `http://localhost:8080/actuator/health`
- **Workers:** Two independent containers (`backend-1` as `worker-1`, `backend-2` as `worker-2`) competing safely on PostgreSQL.

## Running Backend Tests

```bash
cd backend
mvn -B test
```

Runs unit tests (`BackoffCalculatorTest`, `DagValidatorTest`, `StateTransitionValidatorTest`) and full Testcontainers PostgreSQL integration tests (`RelayqIntegrationTest`) covering auth boundaries, submission idempotency, 8-thread concurrent `FOR UPDATE SKIP LOCKED` claiming, expired-lease fencing rejection, idempotent payment ledger deduplication, and DAG step unlocking.

## Running the k6 Benchmark

Definitions (fixed before measuring):
- **Eligible job:** `status IN ('PENDING', 'RETRY_SCHEDULED') AND available_at <= NOW()`.
- **HTTP submit p95:** `http_req_duration` p(95) from k6 for `POST /api/v1/jobs`.
- **Queue wait p95:** `started_at - created_at` for single-step `ECHO`, `attempt = 1`, `SUCCEEDED`.
- **End-to-end p95:** `completed_at - created_at` for single-step `ECHO`, `attempt = 1`, `SUCCEEDED`.

```bash
k6 run -e RELAYQ_URL=http://localhost:8080 -e RELAYQ_API_KEY=relayq-local-dev-key k6/load.js
```

> **Note:** This repository intentionally contains no fabricated benchmark numbers. Record your actual results alongside your CPU/RAM/OS specs when you run `k6/load.js` locally.
>
> **Preview Mode Note:** Inside browser-only sandboxes without Java/Docker, `server.ts` serves a compatible Express API so you can interactively test the React console, while the authoritative Java 21 + Spring Boot implementation lives under `backend/`.
