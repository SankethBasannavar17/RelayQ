package com.relayq.repository;

import com.relayq.domain.Job;
import com.relayq.domain.JobEvent;
import com.relayq.domain.JobStatus;
import com.relayq.domain.JobType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Explicit Spring JDBC repository so PostgreSQL locking SQL
 * (FOR UPDATE SKIP LOCKED) and fencing token predicates remain fully visible.
 */
@Repository
public class JobRepository {

    private static final String SELECT_COLUMNS = """
            id, workflow_id, step_key, type, status,
            payload::text AS payload_json, result::text AS result_json,
            priority, attempt, max_attempts, available_at,
            lease_owner, lease_token, lease_expires_at, fencing_token,
            idempotency_key, payload_hash, last_error,
            created_at, started_at, updated_at, completed_at
            """;

    private static final RowMapper<Job> JOB_MAPPER = JobRepository::mapJob;

    private static final RowMapper<JobEvent> EVENT_MAPPER = (rs, rowNum) -> new JobEvent(
            rs.getLong("id"),
            UUID.fromString(rs.getString("job_id")),
            rs.getString("event_type"),
            rs.getString("from_status"),
            rs.getString("to_status"),
            rs.getString("worker_id"),
            rs.getObject("fencing_token", Long.class),
            rs.getObject("attempt", Integer.class),
            rs.getString("detail"),
            rs.getTimestamp("created_at").toInstant()
    );

    private final JdbcTemplate jdbc;

    public JobRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean insertJob(Job job) {
        int rows = jdbc.update("""
                INSERT INTO jobs (
                    id, workflow_id, step_key, type, status, payload, priority,
                    attempt, max_attempts, available_at, fencing_token,
                    idempotency_key, payload_hash, created_at, updated_at
                ) VALUES (
                    ?, ?, ?, ?, ?, ?::jsonb, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?
                )
                ON CONFLICT (idempotency_key) DO NOTHING
                """,
                job.id(),
                job.workflowId(),
                job.stepKey(),
                job.type().name(),
                job.status().name(),
                job.payloadJson(),
                job.priority(),
                job.attempt(),
                job.maxAttempts(),
                Timestamp.from(job.availableAt()),
                job.fencingToken(),
                job.idempotencyKey(),
                job.payloadHash(),
                Timestamp.from(job.createdAt()),
                Timestamp.from(job.updatedAt())
        );
        return rows == 1;
    }

    /**
     * Atomically claims the highest-priority eligible job using FOR UPDATE SKIP LOCKED.
     * Increments fencing_token monotonically so any stale worker holding an older token
     * will have its heartbeat/commit rejected.
     */
    public Optional<Job> claimNextEligible(String workerId, long leaseDurationMs) {
        UUID leaseToken = UUID.randomUUID();
        List<Job> claimed = jdbc.query("""
                WITH next_job AS (
                    SELECT id
                    FROM jobs
                    WHERE status IN ('PENDING', 'RETRY_SCHEDULED')
                      AND available_at <= NOW()
                    ORDER BY priority DESC, available_at ASC, created_at ASC
                    LIMIT 1
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE jobs j
                SET status           = 'RUNNING',
                    attempt          = j.attempt + 1,
                    lease_owner      = ?,
                    lease_token      = ?,
                    lease_expires_at = NOW() + (? * INTERVAL '1 millisecond'),
                    fencing_token    = j.fencing_token + 1,
                    started_at       = COALESCE(j.started_at, NOW()),
                    updated_at       = NOW()
                FROM next_job
                WHERE j.id = next_job.id
                RETURNING
                    j.id, j.workflow_id, j.step_key, j.type, j.status,
                    j.payload::text AS payload_json, j.result::text AS result_json,
                    j.priority, j.attempt, j.max_attempts, j.available_at,
                    j.lease_owner, j.lease_token, j.lease_expires_at, j.fencing_token,
                    j.idempotency_key, j.payload_hash, j.last_error,
                    j.created_at, j.started_at, j.updated_at, j.completed_at
                """,
                JOB_MAPPER,
                workerId,
                leaseToken,
                leaseDurationMs
        );
        return claimed.stream().findFirst();
    }

    /**
     * Renews lease only if the caller still owns the job and holds the latest fencing_token.
     */
    public boolean renewHeartbeat(UUID jobId, String workerId, long fencingToken, long leaseDurationMs) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET lease_expires_at = NOW() + (? * INTERVAL '1 millisecond'),
                    updated_at       = NOW()
                WHERE id = ?
                  AND status = 'RUNNING'
                  AND lease_owner = ?
                  AND fencing_token = ?
                """,
                leaseDurationMs,
                jobId,
                workerId,
                fencingToken
        );
        return updated == 1;
    }

    /**
     * Commits completion ONLY when fencing_token matches (stale worker protection).
     */
    public boolean markSucceeded(UUID jobId, String workerId, long fencingToken, String resultJson) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET status           = 'SUCCEEDED',
                    result           = ?::jsonb,
                    lease_owner      = NULL,
                    lease_token      = NULL,
                    lease_expires_at = NULL,
                    completed_at     = NOW(),
                    updated_at       = NOW()
                WHERE id = ?
                  AND status = 'RUNNING'
                  AND lease_owner = ?
                  AND fencing_token = ?
                """,
                resultJson,
                jobId,
                workerId,
                fencingToken
        );
        return updated == 1;
    }

    public boolean markRetryScheduled(
            UUID jobId,
            String workerId,
            long fencingToken,
            Instant nextAvailableAt,
            String errorMessage
    ) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET status           = 'RETRY_SCHEDULED',
                    available_at     = ?,
                    last_error       = ?,
                    lease_owner      = NULL,
                    lease_token      = NULL,
                    lease_expires_at = NULL,
                    updated_at       = NOW()
                WHERE id = ?
                  AND status = 'RUNNING'
                  AND lease_owner = ?
                  AND fencing_token = ?
                """,
                Timestamp.from(nextAvailableAt),
                errorMessage,
                jobId,
                workerId,
                fencingToken
        );
        return updated == 1;
    }

    public boolean markDeadLetter(UUID jobId, String workerId, long fencingToken, String errorMessage) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET status           = 'DEAD_LETTER',
                    last_error       = ?,
                    lease_owner      = NULL,
                    lease_token      = NULL,
                    lease_expires_at = NULL,
                    completed_at     = NOW(),
                    updated_at       = NOW()
                WHERE id = ?
                  AND status = 'RUNNING'
                  AND lease_owner = ?
                  AND fencing_token = ?
                """,
                errorMessage,
                jobId,
                workerId,
                fencingToken
        );
        return updated == 1;
    }

    /**
     * Reclaims jobs whose leases expired (e.g., SIGKILLed or GC-paused worker).
     * Bumps fencing_token so the old worker cannot commit if it wakes up later.
     */
    public List<Job> reapExpiredLeases() {
        return jdbc.query("""
                UPDATE jobs
                SET status = CASE WHEN attempt >= max_attempts THEN 'DEAD_LETTER' ELSE 'RETRY_SCHEDULED' END,
                    available_at = CASE WHEN attempt >= max_attempts THEN available_at ELSE NOW() END,
                    completed_at = CASE WHEN attempt >= max_attempts THEN NOW() ELSE completed_at END,
                    last_error = 'Lease expired before worker committed (reclaimed by reaper)',
                    lease_owner = NULL,
                    lease_token = NULL,
                    lease_expires_at = NULL,
                    fencing_token = fencing_token + 1,
                    updated_at = NOW()
                WHERE status = 'RUNNING'
                  AND lease_expires_at < NOW()
                RETURNING
                    id, workflow_id, step_key, type, status,
                    payload::text AS payload_json, result::text AS result_json,
                    priority, attempt, max_attempts, available_at,
                    lease_owner, lease_token, lease_expires_at, fencing_token,
                    idempotency_key, payload_hash, last_error,
                    created_at, started_at, updated_at, completed_at
                """,
                JOB_MAPPER
        );
    }

    public boolean cancelJob(UUID jobId) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET status           = 'CANCELLED',
                    lease_owner      = NULL,
                    lease_token      = NULL,
                    lease_expires_at = NULL,
                    completed_at     = NOW(),
                    updated_at       = NOW(),
                    fencing_token    = fencing_token + 1
                WHERE id = ?
                  AND status IN ('BLOCKED', 'PENDING', 'RETRY_SCHEDULED', 'RUNNING')
                """,
                jobId
        );
        return updated == 1;
    }

    public boolean replayDeadLetter(UUID jobId) {
        int updated = jdbc.update("""
                UPDATE jobs
                SET status           = 'PENDING',
                    attempt          = 0,
                    available_at     = NOW(),
                    completed_at     = NULL,
                    last_error       = NULL,
                    updated_at       = NOW(),
                    fencing_token    = fencing_token + 1
                WHERE id = ?
                  AND status = 'DEAD_LETTER'
                """,
                jobId
        );
        return updated == 1;
    }

    /**
     * Unlocks downstream workflow steps whose upstream dependencies have ALL succeeded.
     */
    public List<UUID> unlockReadyDependents(UUID completedJobId) {
        return jdbc.query("""
                UPDATE jobs child
                SET status     = 'PENDING',
                    updated_at = NOW()
                WHERE child.status = 'BLOCKED'
                  AND EXISTS (
                      SELECT 1 FROM job_dependencies d
                      WHERE d.job_id = child.id AND d.depends_on_job_id = ?
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM job_dependencies d
                      JOIN jobs parent ON parent.id = d.depends_on_job_id
                      WHERE d.job_id = child.id
                        AND parent.status <> 'SUCCEEDED'
                  )
                RETURNING child.id
                """,
                (rs, rowNum) -> UUID.fromString(rs.getString("id")),
                completedJobId
        );
    }

    public void insertDependency(UUID jobId, UUID dependsOnJobId) {
        jdbc.update("""
                INSERT INTO job_dependencies (job_id, depends_on_job_id)
                VALUES (?, ?)
                """,
                jobId,
                dependsOnJobId
        );
    }

    public void appendEvent(
            UUID jobId,
            String eventType,
            String fromStatus,
            String toStatus,
            String workerId,
            Long fencingToken,
            Integer attempt,
            String detail
    ) {
        jdbc.update("""
                INSERT INTO job_events (
                    job_id, event_type, from_status, to_status,
                    worker_id, fencing_token, attempt, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                jobId,
                eventType,
                fromStatus,
                toStatus,
                workerId,
                fencingToken,
                attempt,
                detail == null ? "" : detail
        );
    }

    public Optional<Job> findById(UUID id) {
        return jdbc.query("SELECT " + SELECT_COLUMNS + " FROM jobs WHERE id = ?", JOB_MAPPER, id)
                .stream().findFirst();
    }

    public Optional<Job> findByIdempotencyKey(String idempotencyKey) {
        return jdbc.query("SELECT " + SELECT_COLUMNS + " FROM jobs WHERE idempotency_key = ?", JOB_MAPPER, idempotencyKey)
                .stream().findFirst();
    }

    public List<Job> listJobs(JobStatus statusFilter, int limit, int offset) {
        if (statusFilter != null) {
            return jdbc.query(
                    "SELECT " + SELECT_COLUMNS + " FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
                    JOB_MAPPER, statusFilter.name(), limit, offset
            );
        }
        return jdbc.query(
                "SELECT " + SELECT_COLUMNS + " FROM jobs ORDER BY created_at DESC LIMIT ? OFFSET ?",
                JOB_MAPPER, limit, offset
        );
    }

    public List<Job> findByWorkflowId(UUID workflowId) {
        return jdbc.query(
                "SELECT " + SELECT_COLUMNS + " FROM jobs WHERE workflow_id = ? ORDER BY created_at ASC",
                JOB_MAPPER, workflowId
        );
    }

    public List<JobEvent> findEvents(UUID jobId) {
        return jdbc.query("""
                SELECT id, job_id, event_type, from_status, to_status,
                       worker_id, fencing_token, attempt, detail, created_at
                FROM job_events
                WHERE job_id = ?
                ORDER BY created_at ASC, id ASC
                """,
                EVENT_MAPPER, jobId
        );
    }

    public long countByStatus(JobStatus status) {
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM jobs WHERE status = ?", Long.class, status.name());
        return count == null ? 0L : count;
    }

    public long countEligibleJobs() {
        Long count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM jobs
                WHERE status IN ('PENDING', 'RETRY_SCHEDULED')
                  AND available_at <= NOW()
                """,
                Long.class
        );
        return count == null ? 0L : count;
    }

    private static Job mapJob(ResultSet rs, int rowNum) throws SQLException {
        String wfId = rs.getString("workflow_id");
        String leaseTok = rs.getString("lease_token");
        Timestamp leaseExp = rs.getTimestamp("lease_expires_at");
        Timestamp started = rs.getTimestamp("started_at");
        Timestamp completed = rs.getTimestamp("completed_at");
        return new Job(
                UUID.fromString(rs.getString("id")),
                wfId == null ? null : UUID.fromString(wfId),
                rs.getString("step_key"),
                JobType.valueOf(rs.getString("type")),
                JobStatus.valueOf(rs.getString("status")),
                rs.getString("payload_json"),
                rs.getString("result_json"),
                rs.getInt("priority"),
                rs.getInt("attempt"),
                rs.getInt("max_attempts"),
                rs.getTimestamp("available_at").toInstant(),
                rs.getString("lease_owner"),
                leaseTok == null ? null : UUID.fromString(leaseTok),
                leaseExp == null ? null : leaseExp.toInstant(),
                rs.getLong("fencing_token"),
                rs.getString("idempotency_key"),
                rs.getString("payload_hash"),
                rs.getString("last_error"),
                rs.getTimestamp("created_at").toInstant(),
                started == null ? null : started.toInstant(),
                rs.getTimestamp("updated_at").toInstant(),
                completed == null ? null : completed.toInstant()
        );
    }
}
