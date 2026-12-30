export type JobStatus =
  | 'BLOCKED'
  | 'PENDING'
  | 'RUNNING'
  | 'RETRY_SCHEDULED'
  | 'SUCCEEDED'
  | 'DEAD_LETTER'
  | 'CANCELLED';

export type WorkflowStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';

export type JobType =
  | 'ECHO'
  | 'SLEEP'
  | 'FAIL_THEN_SUCCEED'
  | 'CHARGE_PAYMENT'
  | 'RESERVE_INVENTORY'
  | 'SEND_RECEIPT';

export type WorkerState = 'ONLINE' | 'KILLED' | 'FROZEN' | 'DRAINING' | 'STOPPED';

export interface JobRecord {
  id: string;
  workflowId: string | null;
  stepKey: string | null;
  type: JobType;
  status: JobStatus;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  priority: number;
  attempt: number;
  maxAttempts: number;
  availableAt: number;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: number | null;
  fencingToken: number;
  idempotencyKey: string | null;
  payloadHash: string;
  lastError: string | null;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  completedAt: number | null;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  status: WorkflowStatus;
  idempotencyKey: string | null;
  payloadHash: string;
  totalSteps: number;
  completedSteps: number;
  failedSteps: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface JobDependency {
  jobId: string;
  dependsOnJobId: string;
}

export interface WorkflowDetail {
  workflow: WorkflowRecord;
  steps: JobRecord[];
  dependencies: JobDependency[];
}

export interface JobEventRecord {
  id: number;
  jobId: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  workerId: string | null;
  fencingToken: number | null;
  attempt: number | null;
  detail: string;
  createdAt: number;
}

export interface PaymentEntry {
  id: string;
  idempotencyKey: string;
  jobId: string | null;
  fencingToken: number | null;
  customerId: string;
  amountCents: number;
  currency: string;
  status: 'CHARGED';
  createdAt: number;
}

export interface StructuredLog {
  id: number;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  workerId?: string;
  jobId?: string;
  workflowId?: string;
  fencingToken?: number;
  attempt?: number;
  requestId?: string;
}

export interface WorkerRuntimeInfo {
  id: string;
  state: WorkerState;
  concurrency: number;
  activeJobIds: string[];
  claimedCount: number;
  completedCount: number;
  fencedCount: number;
  freezeUntil: number | null;
  lastPollAt: number | null;
  lastHeartbeatAt: number | null;
}

export interface MetricsSnapshot {
  jobsSubmittedTotal: number;
  jobsClaimedTotal: number;
  jobsSucceededTotal: number;
  jobsRetriedTotal: number;
  jobsDeadLetteredTotal: number;
  jobsCancelledTotal: number;
  jobsReplayedTotal: number;
  fencedCommitsTotal: number;
  leasesExpiredTotal: number;
  duplicatePaymentsPreventedTotal: number;
  redisErrorsTotal: number;
  rateLimitBypassedTotal: number;
  eligibleJobs: number;
  runningJobs: number;
  deadLetterJobs: number;
  queueWaitP50Ms: number | null;
  queueWaitP95Ms: number | null;
  e2eP50Ms: number | null;
  e2eP95Ms: number | null;
  effectiveJobsPerSec: number | null;
  sampleEchoCount: number;
}

export interface StateSnapshot {
  now: number;
  redisOnline: boolean;
  leaseDurationMs: number;
  rateLimitPerMinute: number;
  metrics: MetricsSnapshot;
  workers: WorkerRuntimeInfo[];
  jobs: JobRecord[];
  workflows: WorkflowDetail[];
  payments: PaymentEntry[];
  logs: StructuredLog[];
}

export interface SubmitJobInput {
  type: JobType;
  payload: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  idempotencyKey?: string;
}

export interface SubmitWorkflowStepInput {
  key: string;
  type: JobType;
  payload?: Record<string, unknown>;
  dependsOn?: string[];
  maxAttempts?: number;
}

export interface SubmitWorkflowInput {
  name: string;
  steps: SubmitWorkflowStepInput[];
  idempotencyKey?: string;
}
