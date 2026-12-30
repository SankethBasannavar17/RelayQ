package com.relayq.domain;

import java.time.Instant;
import java.util.UUID;

public record Workflow(
        UUID id,
        String name,
        WorkflowStatus status,
        String idempotencyKey,
        String payloadHash,
        int totalSteps,
        int completedSteps,
        int failedSteps,
        Instant createdAt,
        Instant updatedAt,
        Instant completedAt
) {}
