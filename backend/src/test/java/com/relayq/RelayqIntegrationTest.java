package com.relayq;

import com.relayq.domain.Job;
import com.relayq.domain.JobStatus;
import com.relayq.domain.JobType;
import com.relayq.repository.JobRepository;
import com.relayq.repository.PaymentRepository;
import com.relayq.service.JobService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "relayq.worker.enabled=false",
        "relayq.redis.enabled=false",
        "relayq.security.api-key=test-api-key"
})
@AutoConfigureMockMvc
@Testcontainers
class RelayqIntegrationTest {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:17-alpine")
            .withDatabaseName("relayq")
            .withUsername("relayq")
            .withPassword("relayq");

    @DynamicPropertySource
    static void configureDatasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired private MockMvc mockMvc;
    @Autowired private JobService jobService;
    @Autowired private JobRepository jobRepository;
    @Autowired private PaymentRepository paymentRepository;
    @Autowired private JdbcTemplate jdbcTemplate;

    @Test
    void healthAndAuthBoundariesAreEnforced() throws Exception {
        mockMvc.perform(get("/actuator/health")).andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/jobs")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/jobs").header("X-API-Key", "test-api-key"))
                .andExpect(status().isOk());
    }

    @Test
    void submissionIdempotencyReturnsExistingJobAndRejectsMismatchedPayload() throws Exception {
        String body = """
                {"type":"ECHO","payload":{"order":42}}
                """;
        mockMvc.perform(post("/api/v1/jobs")
                        .header("X-API-Key", "test-api-key")
                        .header("Idempotency-Key", "submit-key-42")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isAccepted())
                .andExpect(header().string("X-Idempotent-Replay", "false"));

        mockMvc.perform(post("/api/v1/jobs")
                        .header("X-API-Key", "test-api-key")
                        .header("Idempotency-Key", "submit-key-42")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(header().string("X-Idempotent-Replay", "true"));

        mockMvc.perform(post("/api/v1/jobs")
                        .header("X-API-Key", "test-api-key")
                        .header("Idempotency-Key", "submit-key-42")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type":"ECHO","payload":{"order":999}}
                                """))
                .andExpect(status().isConflict());
    }

    @Test
    void concurrentWorkersNeverDoubleClaimSameJob() throws Exception {
        jdbcTemplate.update("DELETE FROM jobs");
        int totalJobs = 20;
        for (int i = 0; i < totalJobs; i++) {
            jobService.submitJob(new JobService.SubmitJobCommand(
                    JobType.ECHO, Map.of("index", i), 0, 3, null, null
            ));
        }

        Set<UUID> claimedIds = ConcurrentHashMap.newKeySet();
        try (ExecutorService pool = Executors.newFixedThreadPool(8)) {
            List<Callable<Integer>> tasks = java.util.stream.IntStream.range(0, 8)
                    .<Callable<Integer>>mapToObj(idx -> () -> {
                        int count = 0;
                        String workerId = "test-worker-" + idx;
                        while (true) {
                            Optional<Job> claimed = jobRepository.claimNextEligible(workerId, 10_000L);
                            if (claimed.isEmpty()) {
                                return count;
                            }
                            assertThat(claimedIds.add(claimed.get().id()))
                                    .as("Job %s claimed twice", claimed.get().id())
                                    .isTrue();
                            count++;
                        }
                    })
                    .toList();
            int totalClaimed = 0;
            for (Future<Integer> future : pool.invokeAll(tasks)) {
                totalClaimed += future.get();
            }
            assertThat(totalClaimed).isEqualTo(totalJobs);
        }
        assertThat(claimedIds).hasSize(totalJobs);
    }

    @Test
    void expiredLeaseReaperBumpsFencingTokenAndBlocksStaleWorkerCommit() {
        jdbcTemplate.update("DELETE FROM jobs");
        Job submitted = jobService.submitJob(new JobService.SubmitJobCommand(
                JobType.ECHO, Map.of("case", "fencing"), 0, 3, null, null
        )).value();

        Job firstClaim = jobRepository.claimNextEligible("worker-stale", 10_000L).orElseThrow();
        assertThat(firstClaim.fencingToken()).isEqualTo(1L);

        // Simulate worker crash / GC pause by expiring the lease in PostgreSQL
        jdbcTemplate.update(
                "UPDATE jobs SET lease_expires_at = NOW() - INTERVAL '5 seconds' WHERE id = ?",
                submitted.id()
        );

        List<Job> reclaimed = jobRepository.reapExpiredLeases();
        assertThat(reclaimed).extracting(Job::id).containsExactly(submitted.id());
        assertThat(reclaimed.getFirst().fencingToken()).isEqualTo(2L);
        assertThat(reclaimed.getFirst().status()).isEqualTo(JobStatus.RETRY_SCHEDULED);

        // Stale worker wakes up and tries to commit with old fencing token 1 -> MUST fail
        boolean staleCommit = jobRepository.markSucceeded(
                submitted.id(), "worker-stale", firstClaim.fencingToken(), "{\"stale\":true}"
        );
        assertThat(staleCommit).isFalse();

        // New worker re-claims and commits cleanly with fencing token 3
        Job secondClaim = jobRepository.claimNextEligible("worker-fresh", 10_000L).orElseThrow();
        assertThat(secondClaim.fencingToken()).isEqualTo(3L);
        boolean freshCommit = jobRepository.markSucceeded(
                submitted.id(), "worker-fresh", secondClaim.fencingToken(), "{\"fresh\":true}"
        );
        assertThat(freshCommit).isTrue();
    }

    @Test
    void idempotentPaymentLedgerPreventsDoubleCharge() {
        var first = paymentRepository.chargeIdempotent("pay-order-101", null, 1L, "cust-1", 4999, "USD");
        var retry = paymentRepository.chargeIdempotent("pay-order-101", null, 2L, "cust-1", 4999, "USD");

        assertThat(first.deduplicated()).isFalse();
        assertThat(retry.deduplicated()).isTrue();
        assertThat(retry.entry().id()).isEqualTo(first.entry().id());
    }

    @Test
    void workflowDagUnlocksDependentStepsOnlyAfterParentCompletes() {
        jdbcTemplate.update("DELETE FROM workflows");
        jdbcTemplate.update("DELETE FROM jobs");

        var detail = jobService.submitWorkflow(new JobService.SubmitWorkflowCommand(
                "checkout-flow",
                List.of(
                        new JobService.WorkflowStepCommand("charge", JobType.CHARGE_PAYMENT,
                                Map.of("paymentIdempotencyKey", "wf-pay-1", "customerId", "c1", "amountCents", 2500),
                                List.of(), 3),
                        new JobService.WorkflowStepCommand("receipt", JobType.SEND_RECEIPT,
                                Map.of("email", "buyer@relayq.test"),
                                List.of("charge"), 3)
                ),
                "wf-idem-1"
        )).value();

        assertThat(detail.steps()).hasSize(2);
        Job charge = jobRepository.claimNextEligible("wf-worker", 10_000L).orElseThrow();
        assertThat(charge.stepKey()).isEqualTo("charge");
        // No second job should be claimable while 'charge' is still running
        assertThat(jobRepository.claimNextEligible("wf-worker", 10_000L)).isEmpty();

        assertThat(jobRepository.markSucceeded(charge.id(), "wf-worker", charge.fencingToken(), "{}")).isTrue();
        List<UUID> unlocked = jobRepository.unlockReadyDependents(charge.id());
        assertThat(unlocked).hasSize(1);

        await().atMost(Duration.ofSeconds(2)).untilAsserted(() ->
                assertThat(jobRepository.claimNextEligible("wf-worker", 10_000L))
                        .isPresent()
                        .get()
                        .extracting(Job::stepKey)
                        .isEqualTo("receipt")
        );
    }
}
