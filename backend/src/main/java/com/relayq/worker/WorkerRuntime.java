package com.relayq.worker;

import com.relayq.config.RelayqProperties;
import com.relayq.domain.BackoffCalculator;
import com.relayq.domain.Job;
import com.relayq.repository.JobRepository;
import com.relayq.repository.WorkerRepository;
import com.relayq.repository.WorkflowRepository;
import com.relayq.service.RedisSignalService;
import com.relayq.service.RelayqMetrics;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.context.SmartLifecycle;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Independent worker engine:
 * - Claims eligible jobs safely with PostgreSQL FOR UPDATE SKIP LOCKED
 * - Renews leases with heartbeats guarded by fencing_token
 * - Reclaims expired leases with a periodic reaper
 * - Commits results only when fencing_token matches (stale worker cannot overwrite)
 * - Drains in-flight jobs cleanly during SIGTERM graceful shutdown
 */
@Component
public class WorkerRuntime implements SmartLifecycle {

    private static final Logger log = LoggerFactory.getLogger(WorkerRuntime.class);

    private final RelayqProperties properties;
    private final JobRepository jobRepository;
    private final WorkflowRepository workflowRepository;
    private final WorkerRepository workerRepository;
    private final JobExecutor jobExecutor;
    private final RedisSignalService redisSignalService;
    private final RelayqMetrics metrics;

    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean draining = new AtomicBoolean(false);

    private ScheduledExecutorService scheduler;
    private ExecutorService executor;
    private Semaphore slots;

    public WorkerRuntime(
            RelayqProperties properties,
            JobRepository jobRepository,
            WorkflowRepository workflowRepository,
            WorkerRepository workerRepository,
            JobExecutor jobExecutor,
            RedisSignalService redisSignalService,
            RelayqMetrics metrics
    ) {
        this.properties = properties;
        this.jobRepository = jobRepository;
        this.workflowRepository = workflowRepository;
        this.workerRepository = workerRepository;
        this.jobExecutor = jobExecutor;
        this.redisSignalService = redisSignalService;
        this.metrics = metrics;
    }

    @Override
    public void start() {
        if (!properties.worker().enabled() || !running.compareAndSet(false, true)) {
            return;
        }
        int concurrency = Math.max(1, properties.worker().concurrency());
        this.slots = new Semaphore(concurrency);
        this.executor = Executors.newVirtualThreadPerTaskExecutor();
        this.scheduler = Executors.newScheduledThreadPool(3);

        workerRepository.upsertHeartbeat(properties.worker().id(), "ONLINE", concurrency);

        scheduler.scheduleWithFixedDelay(
                this::pollLoop, 0, properties.worker().pollIntervalMs(), TimeUnit.MILLISECONDS
        );
        scheduler.scheduleWithFixedDelay(
                this::workerHeartbeat, 0, properties.worker().heartbeatIntervalMs(), TimeUnit.MILLISECONDS
        );
        scheduler.scheduleWithFixedDelay(
                this::reapExpired, properties.worker().reaperIntervalMs(),
                properties.worker().reaperIntervalMs(), TimeUnit.MILLISECONDS
        );
        log.info("RelayQ worker started workerId={} concurrency={} leaseMs={}",
                properties.worker().id(), concurrency, properties.worker().leaseDurationMs());
    }

    private void pollLoop() {
        if (!running.get() || draining.get()) {
            return;
        }
        while (running.get() && !draining.get() && slots.tryAcquire()) {
            Optional<Job> claimed;
            try {
                claimed = jobRepository.claimNextEligible(
                        properties.worker().id(),
                        properties.worker().leaseDurationMs()
                );
            } catch (Exception ex) {
                slots.release();
                log.error("Failed claiming job from PostgreSQL: {}", ex.getMessage());
                return;
            }
            if (claimed.isEmpty()) {
                slots.release();
                return;
            }
            Job job = claimed.get();
            metrics.jobsClaimed.increment();
            workerRepository.incrementClaimed(properties.worker().id());
            jobRepository.appendEvent(job.id(), "CLAIMED", "PENDING", "RUNNING",
                    properties.worker().id(), job.fencingToken(), job.attempt(),
                    "Claimed with lease=" + properties.worker().leaseDurationMs() + "ms");
            if (job.workflowId() != null) {
                workflowRepository.recomputeProgress(job.workflowId());
            }
            executor.submit(() -> runClaimedJob(job));
        }
    }

    private void runClaimedJob(Job job) {
        long startNanos = System.nanoTime();
        String workerId = properties.worker().id();

        ScheduledFuture<?> heartbeatTask = scheduler.scheduleAtFixedRate(() -> {
            try {
                boolean renewed = jobRepository.renewHeartbeat(
                        job.id(), workerId, job.fencingToken(), properties.worker().leaseDurationMs()
                );
                if (!renewed) {
                    log.warn("Heartbeat lost ownership jobId={} workerId={} fencingToken={}",
                            job.id(), workerId, job.fencingToken());
                }
            } catch (Exception ex) {
                log.warn("Heartbeat error jobId={} error={}", job.id(), ex.getMessage());
            }
        }, properties.worker().heartbeatIntervalMs(), properties.worker().heartbeatIntervalMs(), TimeUnit.MILLISECONDS);

        try (var ignoredJob = MDC.putCloseable("jobId", job.id().toString());
             var ignoredWorker = MDC.putCloseable("workerId", workerId);
             var ignoredToken = MDC.putCloseable("fencingToken", String.valueOf(job.fencingToken()))) {

            String resultJson = jobExecutor.execute(job);
            boolean committed = jobRepository.markSucceeded(job.id(), workerId, job.fencingToken(), resultJson);

            if (!committed) {
                metrics.fencedCommits.increment();
                workerRepository.incrementFenced(workerId);
                jobRepository.appendEvent(job.id(), "FENCED_COMMIT", "RUNNING", null,
                        workerId, job.fencingToken(), job.attempt(),
                        "Stale worker commit rejected by fencing_token check");
                log.warn("Fenced stale commit rejected jobId={} fencingToken={}", job.id(), job.fencingToken());
                return;
            }

            metrics.jobsSucceeded.increment();
            metrics.recordExecutionDuration(Duration.ofNanos(System.nanoTime() - startNanos));
            workerRepository.incrementCompleted(workerId);
            jobRepository.appendEvent(job.id(), "SUCCEEDED", "RUNNING", "SUCCEEDED",
                    workerId, job.fencingToken(), job.attempt(), "Completed cleanly");

            if (job.workflowId() != null) {
                List<UUID> unlocked = jobRepository.unlockReadyDependents(job.id());
                for (UUID nextId : unlocked) {
                    jobRepository.appendEvent(nextId, "UNLOCKED", "BLOCKED", "PENDING",
                            workerId, null, 0, "All upstream dependencies succeeded");
                    redisSignalService.notifyJobAvailable(nextId.toString());
                }
                workflowRepository.recomputeProgress(job.workflowId());
            }
        } catch (Exception ex) {
            handleFailure(job, workerId, ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage());
        } finally {
            heartbeatTask.cancel(false);
            slots.release();
        }
    }

    private void handleFailure(Job job, String workerId, String errorMessage) {
        if (job.attempt() >= job.maxAttempts()) {
            boolean dead = jobRepository.markDeadLetter(job.id(), workerId, job.fencingToken(), errorMessage);
            if (!dead) {
                metrics.fencedCommits.increment();
                workerRepository.incrementFenced(workerId);
                return;
            }
            metrics.jobsDeadLettered.increment();
            jobRepository.appendEvent(job.id(), "DEAD_LETTERED", "RUNNING", "DEAD_LETTER",
                    workerId, job.fencingToken(), job.attempt(), errorMessage);
            if (job.workflowId() != null) {
                workflowRepository.recomputeProgress(job.workflowId());
            }
            return;
        }

        Duration delay = BackoffCalculator.computeDelay(
                job.attempt(),
                properties.worker().baseBackoffMs(),
                properties.worker().maxBackoffMs(),
                properties.worker().jitterRatio()
        );
        Instant nextAt = Instant.now().plus(delay);
        boolean scheduled = jobRepository.markRetryScheduled(job.id(), workerId, job.fencingToken(), nextAt, errorMessage);
        if (!scheduled) {
            metrics.fencedCommits.increment();
            workerRepository.incrementFenced(workerId);
            return;
        }
        metrics.jobsRetried.increment();
        jobRepository.appendEvent(job.id(), "RETRY_SCHEDULED", "RUNNING", "RETRY_SCHEDULED",
                workerId, job.fencingToken(), job.attempt(),
                "Backoff " + delay.toMillis() + "ms after error: " + errorMessage);
    }

    private void workerHeartbeat() {
        if (!running.get()) {
            return;
        }
        try {
            String state = draining.get() ? "DRAINING" : "ONLINE";
            workerRepository.upsertHeartbeat(properties.worker().id(), state, properties.worker().concurrency());
        } catch (Exception ex) {
            log.warn("Worker heartbeat failed: {}", ex.getMessage());
        }
    }

    private void reapExpired() {
        if (!running.get()) {
            return;
        }
        try {
            List<Job> reclaimed = jobRepository.reapExpiredLeases();
            for (Job job : reclaimed) {
                metrics.leasesExpired.increment();
                jobRepository.appendEvent(job.id(), "LEASE_EXPIRED", "RUNNING", job.status().name(),
                        "reaper", job.fencingToken(), job.attempt(),
                        "Expired lease reclaimed; fencing_token bumped to " + job.fencingToken());
                if (job.workflowId() != null) {
                    workflowRepository.recomputeProgress(job.workflowId());
                }
            }
        } catch (Exception ex) {
            log.warn("Lease reaper error: {}", ex.getMessage());
        }
    }

    @Override
    public void stop() {
        if (!running.get()) {
            return;
        }
        draining.set(true);
        workerRepository.upsertHeartbeat(properties.worker().id(), "DRAINING", properties.worker().concurrency());
        log.info("Draining RelayQ worker {}", properties.worker().id());
        if (scheduler != null) {
            scheduler.shutdown();
        }
        if (executor != null) {
            executor.shutdown();
            try {
                executor.awaitTermination(15, TimeUnit.SECONDS);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
            }
        }
        running.set(false);
        workerRepository.upsertHeartbeat(properties.worker().id(), "STOPPED", properties.worker().concurrency());
    }

    @Override
    public boolean isRunning() {
        return running.get();
    }
}
