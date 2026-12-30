package com.relayq.domain;

import java.time.Instant;

public record WorkerInfo(
        String id,
        String state,
        int concurrency,
        long claimedCount,
        long completedCount,
        long fencedCount,
        Instant lastHeartbeatAt,
        Instant startedAt
) {}
