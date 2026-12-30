package com.relayq.domain;

import java.time.Instant;
import java.util.UUID;

public record PaymentEntry(
        UUID id,
        String idempotencyKey,
        UUID jobId,
        Long fencingToken,
        String customerId,
        int amountCents,
        String currency,
        String status,
        Instant createdAt
) {}
