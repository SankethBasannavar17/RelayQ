package com.relayq.domain;

public enum JobStatus {
    BLOCKED,
    PENDING,
    RUNNING,
    RETRY_SCHEDULED,
    SUCCEEDED,
    DEAD_LETTER,
    CANCELLED;

    public boolean isTerminal() {
        return this == SUCCEEDED || this == DEAD_LETTER || this == CANCELLED;
    }
}
