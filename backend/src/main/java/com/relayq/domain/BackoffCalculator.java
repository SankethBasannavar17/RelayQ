package com.relayq.domain;

import java.time.Duration;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Exponential backoff with configurable jitter (defaults to AWS full jitter)
 * to prevent synchronized retry storms ("thundering herd") after outages.
 */
public final class BackoffCalculator {

    private BackoffCalculator() {}

    public static Duration computeDelay(int attempt, long baseDelayMs, long maxDelayMs, double jitterRatio) {
        if (attempt < 1) {
            throw new IllegalArgumentException("attempt must be >= 1");
        }
        if (baseDelayMs < 0 || maxDelayMs < baseDelayMs) {
            throw new IllegalArgumentException("Invalid backoff bounds");
        }
        int exponent = Math.min(attempt - 1, 20);
        double raw = baseDelayMs * Math.pow(2.0, exponent);
        long capped = (long) Math.min(raw, maxDelayMs);
        double clampedJitter = Math.max(0.0, Math.min(1.0, jitterRatio));
        long fixedPart = (long) (capped * (1.0 - clampedJitter));
        long randomPart = capped - fixedPart;
        long jittered = randomPart > 0
                ? fixedPart + ThreadLocalRandom.current().nextLong(randomPart + 1)
                : fixedPart;
        return Duration.ofMillis(jittered);
    }
}
