package com.relayq.service;

import com.relayq.config.RelayqProperties;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.TimeUnit;

/**
 * Optional Redis integration for worker wake-up notifications and fixed-window rate limiting.
 * Crucially, EVERY method fails open: if Redis is down, jobs remain durable and claimable in PostgreSQL.
 */
@Service
public class RedisSignalService {

    private static final Logger log = LoggerFactory.getLogger(RedisSignalService.class);

    public record RateLimitResult(boolean allowed, String status, int limit, int remaining) {}

    private final RelayqProperties properties;
    private final StringRedisTemplate redisTemplate;
    private final Counter redisErrors;
    private final Counter rateLimitBypassed;

    public RedisSignalService(
            RelayqProperties properties,
            ObjectProvider<StringRedisTemplate> redisTemplateProvider,
            MeterRegistry meterRegistry
    ) {
        this.properties = properties;
        this.redisTemplate = redisTemplateProvider.getIfAvailable();
        this.redisErrors = Counter.builder("relayq.redis.errors").register(meterRegistry);
        this.rateLimitBypassed = Counter.builder("relayq.ratelimit.bypassed").register(meterRegistry);
    }

    public boolean isOnline() {
        if (!properties.redis().enabled() || redisTemplate == null) {
            return false;
        }
        try {
            String pong = redisTemplate.getConnectionFactory().getConnection().ping();
            return "PONG".equalsIgnoreCase(pong);
        } catch (Exception ex) {
            return false;
        }
    }

    public void notifyJobAvailable(String jobId) {
        if (!properties.redis().enabled() || redisTemplate == null) {
            return;
        }
        try {
            redisTemplate.convertAndSend(properties.redis().channel(), jobId);
        } catch (Exception ex) {
            redisErrors.increment();
            log.warn("Redis publish failed; workers will pick up job via PostgreSQL polling. jobId={} error={}",
                    jobId, ex.getMessage());
        }
    }

    public RateLimitResult checkRateLimit(String clientKey) {
        int limit = properties.redis().rateLimitPerMinute();
        if (!properties.redis().enabled() || redisTemplate == null) {
            rateLimitBypassed.increment();
            return new RateLimitResult(true, "DISABLED_FAIL_OPEN", limit, limit);
        }
        long epochMinute = Instant.now().getEpochSecond() / 60;
        String key = "relayq:rl:" + clientKey + ":" + epochMinute;
        try {
            Long count = redisTemplate.opsForValue().increment(key);
            if (count != null && count == 1L) {
                redisTemplate.expire(key, Duration.ofSeconds(65).toSeconds(), TimeUnit.SECONDS);
            }
            long current = count == null ? 0L : count;
            boolean allowed = current <= limit;
            int remaining = (int) Math.max(0, limit - current);
            return new RateLimitResult(allowed, allowed ? "OK" : "LIMITED", limit, remaining);
        } catch (Exception ex) {
            redisErrors.increment();
            rateLimitBypassed.increment();
            log.warn("Redis rate limiter unavailable; failing open. error={}", ex.getMessage());
            return new RateLimitResult(true, "BYPASSED_FAIL_OPEN", limit, limit);
        }
    }
}
