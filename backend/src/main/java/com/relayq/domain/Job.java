package com.relayq.domain;

import java.time.Instant;
import java.util.UUID;

public record Job(
        UUID id,
        UUID workflowId,
        String stepKey,
        JobType type,
        JobStatus status,
        String payloadJson,
        String resultJson,
        int priority,
        int attempt,
        int maxAttempts,
        Instant availableAt,
        String leaseOwner,
        UUID leaseToken,
        Instant leaseExpiresAt,
        long fencingToken,
        String idempotencyKey,
        String payloadHash,
        String lastError,
        Instant createdAt,
        Instant startedAt,
        Instant updatedAt,
        Instant completedAt
) {}
