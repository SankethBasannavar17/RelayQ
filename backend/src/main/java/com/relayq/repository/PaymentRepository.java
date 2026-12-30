package com.relayq.repository;

import com.relayq.domain.PaymentEntry;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Demonstrates idempotent side effects using a UNIQUE constraint on idempotency_key.
 * Retries or duplicate deliveries return the original payment record instead of double-charging.
 */
@Repository
public class PaymentRepository {

    private static final RowMapper<PaymentEntry> MAPPER = (rs, rowNum) -> {
        String jobId = rs.getString("job_id");
        return new PaymentEntry(
                UUID.fromString(rs.getString("id")),
                rs.getString("idempotency_key"),
                jobId == null ? null : UUID.fromString(jobId),
                rs.getObject("fencing_token", Long.class),
                rs.getString("customer_id"),
                rs.getInt("amount_cents"),
                rs.getString("currency").trim(),
                rs.getString("status"),
                rs.getTimestamp("created_at").toInstant()
        );
    };

    private final JdbcTemplate jdbc;

    public PaymentRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record ChargeResult(PaymentEntry entry, boolean deduplicated) {}

    public ChargeResult chargeIdempotent(
            String idempotencyKey,
            UUID jobId,
            Long fencingToken,
            String customerId,
            int amountCents,
            String currency
    ) {
        UUID newId = UUID.randomUUID();
        int inserted = jdbc.update("""
                INSERT INTO payment_ledger (
                    id, idempotency_key, job_id, fencing_token,
                    customer_id, amount_cents, currency, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CHARGED')
                ON CONFLICT (idempotency_key) DO NOTHING
                """,
                newId,
                idempotencyKey,
                jobId,
                fencingToken,
                customerId,
                amountCents,
                currency
        );
        PaymentEntry entry = findByIdempotencyKey(idempotencyKey)
                .orElseThrow(() -> new IllegalStateException("Payment row missing after idempotent insert"));
        return new ChargeResult(entry, inserted == 0);
    }

    public Optional<PaymentEntry> findByIdempotencyKey(String idempotencyKey) {
        return jdbc.query("SELECT * FROM payment_ledger WHERE idempotency_key = ?", MAPPER, idempotencyKey)
                .stream().findFirst();
    }

    public List<PaymentEntry> listRecent(int limit) {
        return jdbc.query("SELECT * FROM payment_ledger ORDER BY created_at DESC LIMIT ?", MAPPER, limit);
    }
}
