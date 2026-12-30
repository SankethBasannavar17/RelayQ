package com.relayq.domain;

import org.junit.jupiter.api.Test;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class BackoffCalculatorTest {

    @Test
    void growsExponentiallyWithoutJitterAndCapsAtMax() {
        assertThat(BackoffCalculator.computeDelay(1, 500, 5000, 0.0)).isEqualTo(Duration.ofMillis(500));
        assertThat(BackoffCalculator.computeDelay(2, 500, 5000, 0.0)).isEqualTo(Duration.ofMillis(1000));
        assertThat(BackoffCalculator.computeDelay(3, 500, 5000, 0.0)).isEqualTo(Duration.ofMillis(2000));
        assertThat(BackoffCalculator.computeDelay(10, 500, 5000, 0.0)).isEqualTo(Duration.ofMillis(5000));
    }

    @Test
    void fullJitterStaysWithinBounds() {
        for (int i = 0; i < 100; i++) {
            Duration delay = BackoffCalculator.computeDelay(3, 500, 5000, 1.0);
            assertThat(delay).isBetween(Duration.ZERO, Duration.ofMillis(2000));
        }
    }

    @Test
    void rejectsNonPositiveAttempt() {
        assertThatThrownBy(() -> BackoffCalculator.computeDelay(0, 500, 5000, 0.5))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
