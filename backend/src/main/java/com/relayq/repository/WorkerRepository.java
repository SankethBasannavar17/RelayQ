package com.relayq.repository;

import com.relayq.domain.WorkerInfo;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public class WorkerRepository {

    private static final RowMapper<WorkerInfo> MAPPER = (rs, rowNum) -> new WorkerInfo(
            rs.getString("id"),
            rs.getString("state"),
            rs.getInt("concurrency"),
            rs.getLong("claimed_count"),
            rs.getLong("completed_count"),
            rs.getLong("fenced_count"),
            rs.getTimestamp("last_heartbeat_at").toInstant(),
            rs.getTimestamp("started_at").toInstant()
    );

    private final JdbcTemplate jdbc;

    public WorkerRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void upsertHeartbeat(String workerId, String state, int concurrency) {
        jdbc.update("""
                INSERT INTO workers (id, state, concurrency, last_heartbeat_at, started_at)
                VALUES (?, ?, ?, NOW(), NOW())
                ON CONFLICT (id) DO UPDATE
                SET state = EXCLUDED.state,
                    concurrency = EXCLUDED.concurrency,
                    last_heartbeat_at = NOW()
                """,
                workerId, state, concurrency
        );
    }

    public void incrementClaimed(String workerId) {
        jdbc.update("UPDATE workers SET claimed_count = claimed_count + 1 WHERE id = ?", workerId);
    }

    public void incrementCompleted(String workerId) {
        jdbc.update("UPDATE workers SET completed_count = completed_count + 1 WHERE id = ?", workerId);
    }

    public void incrementFenced(String workerId) {
        jdbc.update("UPDATE workers SET fenced_count = fenced_count + 1 WHERE id = ?", workerId);
    }

    public List<WorkerInfo> listWorkers() {
        return jdbc.query("SELECT * FROM workers ORDER BY id ASC", MAPPER);
    }
}
