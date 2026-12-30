package com.relayq.repository;

import com.relayq.domain.Workflow;
import com.relayq.domain.WorkflowStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class WorkflowRepository {

    private static final RowMapper<Workflow> MAPPER = (rs, rowNum) -> {
        Timestamp completed = rs.getTimestamp("completed_at");
        return new Workflow(
                UUID.fromString(rs.getString("id")),
                rs.getString("name"),
                WorkflowStatus.valueOf(rs.getString("status")),
                rs.getString("idempotency_key"),
                rs.getString("payload_hash"),
                rs.getInt("total_steps"),
                rs.getInt("completed_steps"),
                rs.getInt("failed_steps"),
                rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("updated_at").toInstant(),
                completed == null ? null : completed.toInstant()
        );
    };

    private final JdbcTemplate jdbc;

    public WorkflowRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean insertWorkflow(Workflow wf) {
        int rows = jdbc.update("""
                INSERT INTO workflows (
                    id, name, status, idempotency_key, payload_hash,
                    total_steps, completed_steps, failed_steps
                ) VALUES (?, ?, ?, ?, ?, ?, 0, 0)
                ON CONFLICT (idempotency_key) DO NOTHING
                """,
                wf.id(),
                wf.name(),
                wf.status().name(),
                wf.idempotencyKey(),
                wf.payloadHash(),
                wf.totalSteps()
        );
        return rows == 1;
    }

    public Optional<Workflow> findById(UUID id) {
        return jdbc.query("SELECT * FROM workflows WHERE id = ?", MAPPER, id)
                .stream().findFirst();
    }

    public Optional<Workflow> findByIdempotencyKey(String key) {
        return jdbc.query("SELECT * FROM workflows WHERE idempotency_key = ?", MAPPER, key)
                .stream().findFirst();
    }

    public List<Workflow> listAll(int limit) {
        return jdbc.query("SELECT * FROM workflows ORDER BY created_at DESC LIMIT ?", MAPPER, limit);
    }

    public record DependencyEdge(UUID jobId, UUID dependsOnJobId) {}

    public List<DependencyEdge> findDependencies(UUID workflowId) {
        return jdbc.query("""
                SELECT d.job_id, d.depends_on_job_id
                FROM job_dependencies d
                JOIN jobs j ON j.id = d.job_id
                WHERE j.workflow_id = ?
                """,
                (rs, rowNum) -> new DependencyEdge(
                        UUID.fromString(rs.getString("job_id")),
                        UUID.fromString(rs.getString("depends_on_job_id"))
                ),
                workflowId
        );
    }

    public void recomputeProgress(UUID workflowId) {
        jdbc.update("""
                UPDATE workflows w
                SET completed_steps = stats.done_cnt,
                    failed_steps    = stats.fail_cnt,
                    status = CASE
                        WHEN stats.cancel_cnt = w.total_steps THEN 'CANCELLED'
                        WHEN stats.fail_cnt > 0 THEN 'FAILED'
                        WHEN stats.done_cnt = w.total_steps THEN 'SUCCEEDED'
                        WHEN stats.run_cnt > 0 OR stats.done_cnt > 0 THEN 'RUNNING'
                        ELSE 'PENDING'
                    END,
                    completed_at = CASE
                        WHEN stats.done_cnt = w.total_steps OR stats.fail_cnt > 0 OR stats.cancel_cnt = w.total_steps
                            THEN COALESCE(w.completed_at, NOW())
                        ELSE NULL
                    END,
                    updated_at = NOW()
                FROM (
                    SELECT
                        COUNT(*) FILTER (WHERE status = 'SUCCEEDED') AS done_cnt,
                        COUNT(*) FILTER (WHERE status = 'DEAD_LETTER') AS fail_cnt,
                        COUNT(*) FILTER (WHERE status = 'CANCELLED') AS cancel_cnt,
                        COUNT(*) FILTER (WHERE status = 'RUNNING') AS run_cnt
                    FROM jobs
                    WHERE workflow_id = ?
                ) stats
                WHERE w.id = ?
                """,
                workflowId,
                workflowId
        );
    }

    public int cancelPendingWorkflowJobs(UUID workflowId) {
        return jdbc.update("""
                UPDATE jobs
                SET status           = 'CANCELLED',
                    lease_owner      = NULL,
                    lease_token      = NULL,
                    lease_expires_at = NULL,
                    completed_at     = NOW(),
                    updated_at       = NOW(),
                    fencing_token    = fencing_token + 1
                WHERE workflow_id = ?
                  AND status IN ('BLOCKED', 'PENDING', 'RETRY_SCHEDULED', 'RUNNING')
                """,
                workflowId
        );
    }
}
