package com.relayq.service;

import com.relayq.repository.JobRepository;
import com.relayq.domain.JobStatus;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.stereotype.Component;

import java.time.Duration;

@Component
public class RelayqMetrics {

    public final Counter jobsSubmitted;
    public final Counter jobsClaimed;
    public final Counter jobsSucceeded;
    public final Counter jobsRetried;
    public final Counter jobsDeadLettered;
    public final Counter jobsCancelled;
    public final Counter jobsReplayed;
    public final Counter fencedCommits;
    public final Counter leasesExpired;
    public final Counter duplicatePaymentsPrevented;
    public final Timer jobExecutionTimer;

    public RelayqMetrics(MeterRegistry registry, JobRepository jobRepository) {
        this.jobsSubmitted = Counter.builder("relayq.jobs.submitted").register(registry);
        this.jobsClaimed = Counter.builder("relayq.jobs.claimed").register(registry);
        this.jobsSucceeded = Counter.builder("relayq.jobs.succeeded").register(registry);
        this.jobsRetried = Counter.builder("relayq.jobs.retried").register(registry);
        this.jobsDeadLettered = Counter.builder("relayq.jobs.dead_lettered").register(registry);
        this.jobsCancelled = Counter.builder("relayq.jobs.cancelled").register(registry);
        this.jobsReplayed = Counter.builder("relayq.jobs.replayed").register(registry);
        this.fencedCommits = Counter.builder("relayq.fenced.commits").register(registry);
        this.leasesExpired = Counter.builder("relayq.leases.expired").register(registry);
        this.duplicatePaymentsPrevented = Counter.builder("relayq.payments.duplicates_prevented").register(registry);
        this.jobExecutionTimer = Timer.builder("relayq.jobs.execution")
                .publishPercentiles(0.5, 0.95, 0.99)
                .register(registry);

        Gauge.builder("relayq.jobs.eligible", jobRepository, JobRepository::countEligibleJobs)
                .description("Jobs in PENDING or RETRY_SCHEDULED with available_at <= NOW()")
                .register(registry);
        Gauge.builder("relayq.jobs.running", jobRepository, r -> r.countByStatus(JobStatus.RUNNING))
                .register(registry);
        Gauge.builder("relayq.jobs.dead_letter", jobRepository, r -> r.countByStatus(JobStatus.DEAD_LETTER))
                .register(registry);
    }

    public void recordExecutionDuration(Duration duration) {
        jobExecutionTimer.record(duration);
    }
}
