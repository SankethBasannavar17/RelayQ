package com.relayq.worker;

import com.relayq.domain.Job;
import com.relayq.repository.PaymentRepository;
import com.relayq.service.RelayqMetrics;
import org.springframework.stereotype.Component;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Executes domain job handlers. Payment charging demonstrates at-least-once delivery
 * combined with an idempotent ledger (unique idempotency_key).
 */
@Component
public class JobExecutor {

    private final PaymentRepository paymentRepository;
    private final RelayqMetrics metrics;
    private final JsonMapper jsonMapper;

    public JobExecutor(PaymentRepository paymentRepository, RelayqMetrics metrics, JsonMapper jsonMapper) {
        this.paymentRepository = paymentRepository;
        this.metrics = metrics;
        this.jsonMapper = jsonMapper;
    }

    public String execute(Job job) throws InterruptedException {
        Map<String, Object> payload = parsePayload(job.payloadJson());
        Map<String, Object> result = new LinkedHashMap<>();

        switch (job.type()) {
            case ECHO -> {
                result.put("echo", payload);
                result.put("attempt", job.attempt());
                result.put("fencingToken", job.fencingToken());
            }
            case SLEEP -> {
                long ms = Math.min(30_000L, Math.max(0L, toLong(payload.get("sleepMs"), 1000L)));
                Thread.sleep(ms);
                result.put("sleptMs", ms);
            }
            case FAIL_THEN_SUCCEED -> {
                int failUntil = (int) toLong(payload.get("failUntilAttempt"), 2L);
                if (job.attempt() <= failUntil) {
                    throw new RuntimeException("Simulated transient failure on attempt " + job.attempt()
                            + " (fails until attempt " + failUntil + ")");
                }
                result.put("recoveredOnAttempt", job.attempt());
            }
            case CHARGE_PAYMENT -> {
                String idempotencyKey = String.valueOf(
                        payload.getOrDefault("paymentIdempotencyKey", "job-" + job.id())
                );
                String customerId = String.valueOf(payload.getOrDefault("customerId", "cust-demo"));
                int amountCents = (int) Math.max(1L, toLong(payload.get("amountCents"), 1000L));
                String currency = String.valueOf(payload.getOrDefault("currency", "USD"));
                PaymentRepository.ChargeResult charge = paymentRepository.chargeIdempotent(
                        idempotencyKey, job.id(), job.fencingToken(), customerId, amountCents, currency
                );
                if (charge.deduplicated()) {
                    metrics.duplicatePaymentsPrevented.increment();
                }
                result.put("paymentId", charge.entry().id().toString());
                result.put("idempotencyKey", charge.entry().idempotencyKey());
                result.put("deduplicated", charge.deduplicated());
                result.put("amountCents", charge.entry().amountCents());
            }
            case RESERVE_INVENTORY -> {
                result.put("reserved", true);
                result.put("sku", payload.getOrDefault("sku", "SKU-DEFAULT"));
                result.put("quantity", toLong(payload.get("quantity"), 1L));
            }
            case SEND_RECEIPT -> {
                result.put("sent", true);
                result.put("email", payload.getOrDefault("email", "customer@example.test"));
            }
        }
        return jsonMapper.writeValueAsString(result);
    }

    private Map<String, Object> parsePayload(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        return jsonMapper.readValue(json, new TypeReference<Map<String, Object>>() {});
    }

    private static long toLong(Object val, long fallback) {
        if (val instanceof Number n) {
            return n.longValue();
        }
        if (val instanceof String s) {
            try {
                return Long.parseLong(s);
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }
}
