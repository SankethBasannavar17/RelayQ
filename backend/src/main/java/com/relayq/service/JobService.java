package com.relayq.service;

import com.relayq.api.ApiException;
import com.relayq.domain.DagValidator;
import com.relayq.domain.HashUtil;
import com.relayq.domain.Job;
import com.relayq.domain.JobEvent;
import com.relayq.domain.JobStatus;
import com.relayq.domain.JobType;
import com.relayq.domain.Workflow;
import com.relayq.domain.WorkflowStatus;
import com.relayq.repository.JobRepository;
import com.relayq.repository.WorkflowRepository;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class JobService {

    public record SubmissionResult<T>(T value, boolean deduplicated) {}

    public record SubmitJobCommand(
            JobType type,
            Map<String, Object> payload,
            Integer priority,
            Integer maxAttempts,
            Instant runAt,
            String idempotencyKey
    ) {}

    public record WorkflowStepCommand(
            String key,
            JobType type,
            Map<String, Object> payload,
            List<String> dependsOn,
            Integer maxAttempts
    ) {}

    public record SubmitWorkflowCommand(
            String name,
            List<WorkflowStepCommand> steps,
            String idempotencyKey
    ) {}

    public record WorkflowDetail(
            Workflow workflow,
            List<Job> steps,
            List<WorkflowRepository.DependencyEdge> dependencies
    ) {}

    private final JobRepository jobRepository;
    private final WorkflowRepository workflowRepository;
    private final RedisSignalService redisSignalService;
    private final RelayqMetrics metrics;
    private final JsonMapper jsonMapper;

    public JobService(
            JobRepository jobRepository,
            WorkflowRepository workflowRepository,
            RedisSignalService redisSignalService,
            RelayqMetrics metrics,
            JsonMapper jsonMapper
    ) {
        this.jobRepository = jobRepository;
        this.workflowRepository = workflowRepository;
        this.redisSignalService = redisSignalService;
        this.metrics = metrics;
        this.jsonMapper = jsonMapper;
    }

    @Transactional
    public SubmissionResult<Job> submitJob(SubmitJobCommand cmd) {
        String payloadJson = serializePayload(cmd.payload());
        String payloadHash = HashUtil.sha256(cmd.type().name() + ":" + payloadJson);
        String idemKey = blankToNull(cmd.idempotencyKey());
        Instant now = Instant.now();
        Instant availableAt = cmd.runAt() == null ? now : cmd.runAt();
        int priority = cmd.priority() == null ? 0 : cmd.priority();
        int maxAttempts = cmd.maxAttempts() == null ? 3 : cmd.maxAttempts();

        if (maxAttempts < 1 || maxAttempts > 20) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_max_attempts", "maxAttempts must be between 1 and 20");
        }

        UUID jobId = UUID.randomUUID();
        Job candidate = new Job(
                jobId, null, null, cmd.type(), JobStatus.PENDING, payloadJson, null,
                priority, 0, maxAttempts, availableAt,
                null, null, null, 0L, idemKey, payloadHash, null,
                now, null, now, null
        );

        boolean inserted = jobRepository.insertJob(candidate);
        if (!inserted && idemKey != null) {
            Job existing = jobRepository.findByIdempotencyKey(idemKey)
                    .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "idempotency_race", "Duplicate idempotency key"));
            if (!existing.payloadHash().equals(payloadHash)) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "idempotency_payload_mismatch",
                        "Idempotency key already used with a different job type or payload"
                );
            }
            return new SubmissionResult<>(existing, true);
        }

        jobRepository.appendEvent(jobId, "SUBMITTED", null, "PENDING", null, 0L, 0,
                "Job submitted" + (idemKey != null ? " (idempotencyKey=" + idemKey + ")" : ""));
        metrics.jobsSubmitted.increment();
        if (!availableAt.isAfter(now)) {
            redisSignalService.notifyJobAvailable(jobId.toString());
        }
        return new SubmissionResult<>(jobRepository.findById(jobId).orElse(candidate), false);
    }

    @Transactional
    public SubmissionResult<WorkflowDetail> submitWorkflow(SubmitWorkflowCommand cmd) {
        if (cmd.name() == null || cmd.name().isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_workflow", "Workflow name is required");
        }
        if (cmd.steps() == null || cmd.steps().isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_workflow", "Workflow must contain at least one step");
        }

        List<DagValidator.StepDefinition> defs = cmd.steps().stream()
                .map(s -> new DagValidator.StepDefinition(s.key(), s.dependsOn()))
                .toList();
        try {
            DagValidator.validateAndSort(defs);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "invalid_dag", ex.getMessage());
        }

        String rawForHash = jsonMapper.writeValueAsString(cmd);
        String payloadHash = HashUtil.sha256(rawForHash);
        String idemKey = blankToNull(cmd.idempotencyKey());
        UUID workflowId = UUID.randomUUID();
        Instant now = Instant.now();

        Workflow wf = new Workflow(
                workflowId, cmd.name(), WorkflowStatus.PENDING, idemKey, payloadHash,
                cmd.steps().size(), 0, 0, now, now, null
        );
        if (!workflowRepository.insertWorkflow(wf) && idemKey != null) {
            Workflow existing = workflowRepository.findByIdempotencyKey(idemKey)
                    .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "idempotency_race", "Duplicate workflow key"));
            if (!existing.payloadHash().equals(payloadHash)) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "idempotency_payload_mismatch",
                        "Idempotency key already used with a different workflow definition"
                );
            }
            return new SubmissionResult<>(getWorkflowDetail(existing.id()), true);
        }

        Map<String, UUID> stepKeyToJobId = new HashMap<>();
        List<UUID> initiallyReady = new ArrayList<>();

        for (WorkflowStepCommand step : cmd.steps()) {
            UUID stepId = UUID.randomUUID();
            stepKeyToJobId.put(step.key(), stepId);
            boolean hasDeps = step.dependsOn() != null && !step.dependsOn().isEmpty();
            JobStatus initialStatus = hasDeps ? JobStatus.BLOCKED : JobStatus.PENDING;
            String stepPayload = serializePayload(step.payload());
            int maxAttempts = step.maxAttempts() == null ? 3 : step.maxAttempts();
            Job stepJob = new Job(
                    stepId, workflowId, step.key(), step.type(), initialStatus,
                    stepPayload, null, 0, 0, maxAttempts, now,
                    null, null, null, 0L, null, HashUtil.sha256(stepPayload), null,
                    now, null, now, null
            );
            jobRepository.insertJob(stepJob);
            jobRepository.appendEvent(stepId, "SUBMITTED", null, initialStatus.name(), null, 0L, 0,
                    "Workflow step '" + step.key() + "' created");
            metrics.jobsSubmitted.increment();
            if (!hasDeps) {
                initiallyReady.add(stepId);
            }
        }

        for (WorkflowStepCommand step : cmd.steps()) {
            if (step.dependsOn() == null) {
                continue;
            }
            UUID childId = stepKeyToJobId.get(step.key());
            for (String depKey : step.dependsOn()) {
                jobRepository.insertDependency(childId, stepKeyToJobId.get(depKey));
            }
        }

        for (UUID readyId : initiallyReady) {
            redisSignalService.notifyJobAvailable(readyId.toString());
        }
        return new SubmissionResult<>(getWorkflowDetail(workflowId), false);
    }

    public Job getJob(UUID id) {
        return jobRepository.findById(id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "job_not_found", "Job not found: " + id));
    }

    public List<Job> listJobs(JobStatus status, int limit, int offset) {
        int clampedLimit = Math.max(1, Math.min(limit, 200));
        int clampedOffset = Math.max(0, offset);
        return jobRepository.listJobs(status, clampedLimit, clampedOffset);
    }

    public List<JobEvent> getJobEvents(UUID id) {
        getJob(id);
        return jobRepository.findEvents(id);
    }

    @Transactional
    public Job cancelJob(UUID id) {
        Job existing = getJob(id);
        if (existing.status().isTerminal()) {
            throw new ApiException(HttpStatus.CONFLICT, "illegal_transition",
                    "Cannot cancel job in terminal status: " + existing.status());
        }
        if (!jobRepository.cancelJob(id)) {
            throw new ApiException(HttpStatus.CONFLICT, "cancel_conflict", "Job could not be cancelled concurrently");
        }
        jobRepository.appendEvent(id, "CANCELLED", existing.status().name(), "CANCELLED", null, null, existing.attempt(),
                "Cancelled via API");
        metrics.jobsCancelled.increment();
        if (existing.workflowId() != null) {
            workflowRepository.recomputeProgress(existing.workflowId());
        }
        return getJob(id);
    }

    @Transactional
    public Job replayDeadLetter(UUID id) {
        Job existing = getJob(id);
        if (existing.status() != JobStatus.DEAD_LETTER) {
            throw new ApiException(HttpStatus.CONFLICT, "not_dead_letter",
                    "Only DEAD_LETTER jobs can be replayed; current status is " + existing.status());
        }
        if (!jobRepository.replayDeadLetter(id)) {
            throw new ApiException(HttpStatus.CONFLICT, "replay_conflict", "Job could not be replayed concurrently");
        }
        jobRepository.appendEvent(id, "REPLAYED", "DEAD_LETTER", "PENDING", null, existing.fencingToken() + 1, 0,
                "Manually replayed from dead-letter queue");
        metrics.jobsReplayed.increment();
        if (existing.workflowId() != null) {
            workflowRepository.recomputeProgress(existing.workflowId());
        }
        redisSignalService.notifyJobAvailable(id.toString());
        return getJob(id);
    }

    public WorkflowDetail getWorkflowDetail(UUID id) {
        Workflow wf = workflowRepository.findById(id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "workflow_not_found", "Workflow not found: " + id));
        return new WorkflowDetail(wf, jobRepository.findByWorkflowId(id), workflowRepository.findDependencies(id));
    }

    public List<WorkflowDetail> listWorkflows() {
        return workflowRepository.listAll(50).stream()
                .map(wf -> new WorkflowDetail(wf, jobRepository.findByWorkflowId(wf.id()), workflowRepository.findDependencies(wf.id())))
                .toList();
    }

    @Transactional
    public WorkflowDetail cancelWorkflow(UUID id) {
        getWorkflowDetail(id);
        int cancelled = workflowRepository.cancelPendingWorkflowJobs(id);
        workflowRepository.recomputeProgress(id);
        try (MDC.MDCCloseable ignored = MDC.putCloseable("workflowId", id.toString())) {
            metrics.jobsCancelled.increment(cancelled);
        }
        return getWorkflowDetail(id);
    }

    private String serializePayload(Map<String, Object> payload) {
        if (payload == null || payload.isEmpty()) {
            return "{}";
        }
        return jsonMapper.writeValueAsString(payload);
    }

    private static String blankToNull(String value) {
        return (value == null || value.isBlank()) ? null : value.trim();
    }
}
