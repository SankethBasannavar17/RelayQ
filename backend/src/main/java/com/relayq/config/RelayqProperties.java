package com.relayq.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "relayq")
public record RelayqProperties(
        Security security,
        Worker worker,
        Redis redis
) {
    public record Security(String apiKey) {}

    public record Worker(
            boolean enabled,
            String id,
            int concurrency,
            long pollIntervalMs,
            long leaseDurationMs,
            long heartbeatIntervalMs,
            long reaperIntervalMs,
            long baseBackoffMs,
            long maxBackoffMs,
            double jitterRatio
    ) {}

    public record Redis(
            boolean enabled,
            String channel,
            int rateLimitPerMinute
    ) {}
}
