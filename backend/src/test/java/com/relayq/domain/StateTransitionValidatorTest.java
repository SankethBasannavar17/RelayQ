package com.relayq.domain;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class StateTransitionValidatorTest {

    @Test
    void allowsExpectedLifecycleTransitions() {
        assertThat(StateTransitionValidator.canTransition(JobStatus.BLOCKED, JobStatus.PENDING)).isTrue();
        assertThat(StateTransitionValidator.canTransition(JobStatus.PENDING, JobStatus.RUNNING)).isTrue();
        assertThat(StateTransitionValidator.canTransition(JobStatus.RUNNING, JobStatus.RETRY_SCHEDULED)).isTrue();
        assertThat(StateTransitionValidator.canTransition(JobStatus.RUNNING, JobStatus.DEAD_LETTER)).isTrue();
        assertThat(StateTransitionValidator.canTransition(JobStatus.DEAD_LETTER, JobStatus.PENDING)).isTrue();
    }

    @Test
    void rejectsTransitionsOutOfSucceededOrCancelled() {
        assertThatThrownBy(() -> StateTransitionValidator.assertCanTransition(JobStatus.SUCCEEDED, JobStatus.RUNNING))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> StateTransitionValidator.assertCanTransition(JobStatus.CANCELLED, JobStatus.PENDING))
                .isInstanceOf(IllegalStateException.class);
    }
}
