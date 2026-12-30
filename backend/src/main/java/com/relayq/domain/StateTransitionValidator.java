package com.relayq.domain;

import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;
import java.util.Set;

/**
 * Enforces the persistent job state machine transitions.
 * PostgreSQL WHERE clauses also guard every transition atomically.
 */
public final class StateTransitionValidator {

    private static final Map<JobStatus, Set<JobStatus>> ALLOWED = new EnumMap<>(JobStatus.class);

    static {
        ALLOWED.put(JobStatus.BLOCKED, EnumSet.of(JobStatus.PENDING, JobStatus.CANCELLED));
        ALLOWED.put(JobStatus.PENDING, EnumSet.of(JobStatus.RUNNING, JobStatus.CANCELLED));
        ALLOWED.put(JobStatus.RUNNING, EnumSet.of(
                JobStatus.SUCCEEDED,
                JobStatus.RETRY_SCHEDULED,
                JobStatus.DEAD_LETTER,
                JobStatus.CANCELLED
        ));
        ALLOWED.put(JobStatus.RETRY_SCHEDULED, EnumSet.of(JobStatus.RUNNING, JobStatus.CANCELLED));
        ALLOWED.put(JobStatus.DEAD_LETTER, EnumSet.of(JobStatus.PENDING));
        ALLOWED.put(JobStatus.SUCCEEDED, EnumSet.noneOf(JobStatus.class));
        ALLOWED.put(JobStatus.CANCELLED, EnumSet.noneOf(JobStatus.class));
    }

    private StateTransitionValidator() {}

    public static boolean canTransition(JobStatus from, JobStatus to) {
        return ALLOWED.getOrDefault(from, Set.of()).contains(to);
    }

    public static void assertCanTransition(JobStatus from, JobStatus to) {
        if (!canTransition(from, to)) {
            throw new IllegalStateException("Illegal job state transition: " + from + " -> " + to);
        }
    }
}
