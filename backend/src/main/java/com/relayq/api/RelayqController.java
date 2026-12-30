package com.relayq.api;

import com.relayq.domain.Job;
import com.relayq.domain.JobEvent;
import com.relayq.domain.JobStatus;
import com.relayq.domain.JobType;
import com.relayq.domain.PaymentEntry;
import com.relayq.domain.WorkerInfo;
import com.relayq.repository.JobRepository;
import com.relayq.repository.PaymentRepository;
import com.relayq.repository.WorkerRepository;
import com.relayq.service.JobService;
import com.relayq.service.RedisSignalService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1")
@Tag(name = "RelayQ", description = "Jobs, DAG workflows, dead-letter queue, workers, and idempotent payment ledger")
public class RelayqController {

    public record SubmitJobRequest(
            @NotNull(message = "type is required") JobType type,
            Map<String, Object> payload,
            Integer priority,
            @Min(value = 1, message = "maxAttempts must be >= 1")
            @Max(value = 20, message = "maxAttempts must be <= 20")
            Integer maxAttempts,
            Instant runAt,
            String idempotencyKey
    ) {}

    public record WorkflowStepRequest(
            @NotBlank(message = "step key is required") String key,
            @NotNull(message = "step type is required") JobType type,
            Map<String, Object> payload,
            List<String> dependsOn,
            Integer maxAttempts
    ) {}

    public record SubmitWorkflowRequest(
            @NotBlank(message = "workflow name is required") String name,
            @NotEmpty(message = "at least one workflow step is required")
            @Valid List<WorkflowStepRequest> steps,
            String idempotencyKey
    ) {}

    public record ChargePaymentRequest(
            @NotBlank(message = "idempotencyKey is required") String idempotencyKey,
            @NotBlank(message = "customerId is required") String customerId,
            @Min(value = 1, message = "amountCents must be > 0") int amountCents,
            String currency
    ) {}

    private final JobService jobService;
    private final JobRepository jobRepository;
    private final WorkerRepository workerRepository;
    private final PaymentRepository paymentRepository;
    private final RedisSignalService redisSignalService;

    public RelayqController(
            JobService jobService,
            JobRepository jobRepository,
            WorkerRepository workerRepository,
            PaymentRepository paymentRepository,
            RedisSignalService redisSignalService
    ) {
        this.jobService = jobService;
        this.jobRepository = jobRepository;
        this.workerRepository = workerRepository;
        this.paymentRepository = paymentRepository;
        this.redisSignalService = redisSignalService;
    }

    @PostMapping("/jobs")
    @Operation(summary = "Submit a job (supports Idempotency-Key header)")
    public ResponseEntity<Job> submitJob(
            @Valid @RequestBody SubmitJobRequest request,
            @RequestHeader(value = "Idempotency-Key", required = false) String headerKey,
            HttpServletRequest httpRequest
    ) {
        checkRateLimit(httpRequest);
        String key = (headerKey != null && !headerKey.isBlank()) ? headerKey : request.idempotencyKey();
        JobService.SubmissionResult<Job> res = jobService.submitJob(new JobService.SubmitJobCommand(
                request.type(),
                request.payload(),
                request.priority(),
                request.maxAttempts(),
                request.runAt(),
                key
        ));
        return ResponseEntity
                .status(res.deduplicated() ? HttpStatus.OK : HttpStatus.ACCEPTED)
                .header("X-Idempotent-Replay", String.valueOf(res.deduplicated()))
                .body(res.value());
    }

    @GetMapping("/jobs")
    @Operation(summary = "List jobs with optional status filter and pagination")
    public List<Job> listJobs(
            @RequestParam(required = false) String status,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset
    ) {
        JobStatus parsed = null;
        if (status != null && !status.isBlank() && !"ALL".equalsIgnoreCase(status)) {
            parsed = JobStatus.valueOf(status.toUpperCase());
        }
        return jobService.listJobs(parsed, limit, offset);
    }

    @GetMapping("/jobs/{id}")
    @Operation(summary = "Fetch job details by ID")
    public Job getJob(@PathVariable UUID id) {
        return jobService.getJob(id);
    }

    @GetMapping("/jobs/{id}/events")
    @Operation(summary = "Fetch state transition audit trail for a job")
    public List<JobEvent> getJobEvents(@PathVariable UUID id) {
        return jobService.getJobEvents(id);
    }

    @PostMapping("/jobs/{id}/cancel")
    @Operation(summary = "Cancel a non-terminal job")
    public Job cancelJob(@PathVariable UUID id) {
        return jobService.cancelJob(id);
    }

    @PostMapping("/workflows")
    @Operation(summary = "Submit a multi-step DAG workflow")
    public ResponseEntity<JobService.WorkflowDetail> submitWorkflow(
            @Valid @RequestBody SubmitWorkflowRequest request,
            @RequestHeader(value = "Idempotency-Key", required = false) String headerKey,
            HttpServletRequest httpRequest
    ) {
        checkRateLimit(httpRequest);
        String key = (headerKey != null && !headerKey.isBlank()) ? headerKey : request.idempotencyKey();
        List<JobService.WorkflowStepCommand> steps = request.steps().stream()
                .map(s -> new JobService.WorkflowStepCommand(s.key(), s.type(), s.payload(), s.dependsOn(), s.maxAttempts()))
                .toList();
        JobService.SubmissionResult<JobService.WorkflowDetail> res = jobService.submitWorkflow(
                new JobService.SubmitWorkflowCommand(request.name(), steps, key)
        );
        return ResponseEntity
                .status(res.deduplicated() ? HttpStatus.OK : HttpStatus.ACCEPTED)
                .header("X-Idempotent-Replay", String.valueOf(res.deduplicated()))
                .body(res.value());
    }

    @GetMapping("/workflows")
    @Operation(summary = "List multi-step workflows with step statuses and DAG edges")
    public List<JobService.WorkflowDetail> listWorkflows() {
        return jobService.listWorkflows();
    }

    @GetMapping("/workflows/{id}")
    public JobService.WorkflowDetail getWorkflow(@PathVariable UUID id) {
        return jobService.getWorkflowDetail(id);
    }

    @PostMapping("/workflows/{id}/cancel")
    public JobService.WorkflowDetail cancelWorkflow(@PathVariable UUID id) {
        return jobService.cancelWorkflow(id);
    }

    @GetMapping("/dlq")
    @Operation(summary = "List jobs in the dead-letter queue")
    public List<Job> listDeadLetters(@RequestParam(defaultValue = "50") int limit) {
        return jobService.listJobs(JobStatus.DEAD_LETTER, limit, 0);
    }

    @PostMapping("/dlq/{id}/replay")
    @Operation(summary = "Replay a dead-letter job back to PENDING")
    public Job replayDeadLetter(@PathVariable UUID id) {
        return jobService.replayDeadLetter(id);
    }

    @GetMapping("/workers")
    @Operation(summary = "List registered workers and heartbeat health")
    public List<WorkerInfo> listWorkers() {
        return workerRepository.listWorkers();
    }

    @GetMapping("/payments")
    @Operation(summary = "List fake payment ledger entries proving side-effect idempotency")
    public List<PaymentEntry> listPayments(@RequestParam(defaultValue = "50") int limit) {
        return paymentRepository.listRecent(Math.max(1, Math.min(limit, 200)));
    }

    @PostMapping("/payments/charge")
    @Operation(summary = "Charge fake payment service idempotently")
    public ResponseEntity<PaymentRepository.ChargeResult> chargePayment(@Valid @RequestBody ChargePaymentRequest request) {
        PaymentRepository.ChargeResult result = paymentRepository.chargeIdempotent(
                request.idempotencyKey(),
                null,
                null,
                request.customerId(),
                request.amountCents(),
                (request.currency() == null || request.currency().isBlank()) ? "USD" : request.currency().toUpperCase()
        );
        return ResponseEntity.ok(result);
    }

    @GetMapping("/overview")
    @Operation(summary = "Summary counts and Redis status for dashboard overview")
    public Map<String, Object> overview() {
        Map<String, Object> counts = new LinkedHashMap<>();
        counts.put("eligible", jobRepository.countEligibleJobs());
        counts.put("pending", jobRepository.countByStatus(JobStatus.PENDING));
        counts.put("retryScheduled", jobRepository.countByStatus(JobStatus.RETRY_SCHEDULED));
        counts.put("running", jobRepository.countByStatus(JobStatus.RUNNING));
        counts.put("succeeded", jobRepository.countByStatus(JobStatus.SUCCEEDED));
        counts.put("deadLetter", jobRepository.countByStatus(JobStatus.DEAD_LETTER));
        counts.put("cancelled", jobRepository.countByStatus(JobStatus.CANCELLED));

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("counts", counts);
        response.put("redisOnline", redisSignalService.isOnline());
        response.put("workers", workerRepository.listWorkers());
        response.put("generatedAt", Instant.now().toString());
        return response;
    }

    private void checkRateLimit(HttpServletRequest request) {
        String key = request.getRemoteAddr() == null ? "unknown" : request.getRemoteAddr();
        RedisSignalService.RateLimitResult rl = redisSignalService.checkRateLimit(key);
        if (!rl.allowed()) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "rate_limited",
                    "Rate limit exceeded (" + rl.limit() + " requests/min)");
        }
    }
}
