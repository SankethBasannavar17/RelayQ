package com.relayq.domain;

import java.time.Instant;
import java.util.UUID;

public record JobEvent(
        long id,
        UUID jobId,
        String eventType,
        String fromStatus,
        String toStatus,
        String workerId,
        Long fencingToken,
        Integer attempt,
        String detail,
        Instant createdAt
) {}
