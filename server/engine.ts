import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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

export interface PersistedState {
  jobs: JobRecord[];
  workflows: WorkflowRecord[];
  dependencies: JobDependency[];
  events: JobEventRecord[];
  payments: PaymentEntry[];
  nextEventId: number;
  counters: {
    submitted: number;
    claimed: number;
    succeeded: number;
    retried: number;
    deadLettered: number;
    cancelled: number;
    replayed: number;
    fencedCommits: number;
    leasesExpired: number;
    duplicatePaymentsPrevented: number;
    redisErrors: number;
    rateLimitBypassed: number;
  };
}

interface WorkerInternal {
  id: string;
  state: WorkerState;
  concurrency: number;
  activeJobs: Map<string, { jobId: string; fencingToken: number; attempt: number; workflowId: string | null; cancelToken: { cancelled: boolean } }>;
  claimedCount: number;
  completedCount: number;
  fencedCount: number;
  freezeUntil: number | null;
  lastPollAt: number | null;
  lastHeartbeatAt: number | null;
  wakePending: boolean;
}

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const VALID_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  BLOCKED: ['PENDING', 'CANCELLED'],
  PENDING: ['RUNNING', 'CANCELLED'],
  RUNNING: ['SUCCEEDED', 'RETRY_SCHEDULED', 'DEAD_LETTER', 'CANCELLED'],
  RETRY_SCHEDULED: ['RUNNING', 'CANCELLED'],
  DEAD_LETTER: ['PENDING'],
  SUCCEEDED: [],
  CANCELLED: [],
};

const VALID_TYPES: Set<string> = new Set([
  'ECHO',
  'SLEEP',
  'FAIL_THEN_SUCCEED',
  'CHARGE_PAYMENT',
  'RESERVE_INVENTORY',
  'SEND_RECEIPT',
]);

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function isTerminal(status: JobStatus): boolean {
  return status === 'SUCCEEDED' || status === 'DEAD_LETTER' || status === 'CANCELLED';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RelayQEngine {
  private readonly statePath: string;
  private readonly jobs = new Map<string, JobRecord>();
  private readonly workflows = new Map<string, WorkflowRecord>();
  private dependencies: JobDependency[] = [];
  private events: JobEventRecord[] = [];
  private payments: PaymentEntry[] = [];
  private logs: StructuredLog[] = [];
  private nextEventId = 1;
  private nextLogId = 1;
  private saveTimer: NodeJS.Timeout | null = null;
  private lastRedisWarnAt = 0;

  private readonly counters = {
    submitted: 0,
    claimed: 0,
    succeeded: 0,
    retried: 0,
    deadLettered: 0,
    cancelled: 0,
    replayed: 0,
    fencedCommits: 0,
    leasesExpired: 0,
    duplicatePaymentsPrevented: 0,
    redisErrors: 0,
    rateLimitBypassed: 0,
  };

  // Config tuned for responsive live interactive demos
  public config = {
    leaseDurationMs: 6000,
    heartbeatIntervalMs: 1500,
    reaperIntervalMs: 1000,
    pollIntervalMs: 300,
    baseDelayMs: 600,
    maxDelayMs: 8000,
    jitterRatio: 1.0,
    rateLimitPerMinute: 120,
    apiKey: process.env.RELAYQ_API_KEY || 'relayq-local-dev-key',
  };

  public redisOnline = true;
  private readonly rateBuckets = new Map<string, { count: number; expiresAt: number }>();
  private readonly workers = new Map<string, WorkerInternal>();
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(dataDir = path.resolve(process.cwd(), 'data')) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.statePath = path.join(dataDir, 'relayq-state.json');

    this.workers.set('worker-1', this.createWorker('worker-1', 2));
    this.workers.set('worker-2', this.createWorker('worker-2', 2));

    this.loadFromDisk();
    this.startLoops();
    this.emitLog('INFO', 'RelayQ prototype engine started with worker-1 and worker-2 (lease=6000ms, poll=300ms)');
  }

  private createWorker(id: string, concurrency: number): WorkerInternal {
    return {
      id,
      state: 'ONLINE',
      concurrency,
      activeJobs: new Map(),
      claimedCount: 0,
      completedCount: 0,
      fencedCount: 0,
      freezeUntil: null,
      lastPollAt: null,
      lastHeartbeatAt: null,
      wakePending: false,
    };
  }

  private startLoops(): void {
    // Worker poll loops (every 100ms check if woken or pollIntervalMs elapsed)
    const pollTimer = setInterval(() => {
      const now = Date.now();
      for (const worker of this.workers.values()) {
        if (worker.state === 'FROZEN' && worker.freezeUntil && now >= worker.freezeUntil) {
          worker.state = 'ONLINE';
          worker.freezeUntil = null;
          this.emitLog('INFO', `Worker resumed after GC pause freeze`, { workerId: worker.id });
        }
        if (worker.state !== 'ONLINE') continue;
        const dueByPoll = !worker.lastPollAt || now - worker.lastPollAt >= this.config.pollIntervalMs;
        if (worker.wakePending || dueByPoll) {
          worker.wakePending = false;
          worker.lastPollAt = now;
          this.claimAndDispatch(worker, now);
        }
      }
    }, 80);

    // Lease heartbeat scheduler
    const hbTimer = setInterval(() => {
      const now = Date.now();
      for (const worker of this.workers.values()) {
        if (worker.state === 'KILLED' || worker.state === 'FROZEN' || worker.state === 'STOPPED') {
          continue;
        }
        if (worker.activeJobs.size === 0) continue;
        worker.lastHeartbeatAt = now;
        for (const active of Array.from(worker.activeJobs.values())) {
          const job = this.jobs.get(active.jobId);
          if (
            !job ||
            job.status !== 'RUNNING' ||
            job.leaseOwner !== worker.id ||
            job.fencingToken !== active.fencingToken
          ) {
            worker.activeJobs.delete(active.jobId);
            active.cancelToken.cancelled = true;
            this.emitLog('WARN', `Heartbeat rejected (fenced or cancelled); evicted local lease`, {
              workerId: worker.id,
              jobId: active.jobId,
              fencingToken: active.fencingToken,
            });
            continue;
          }
          job.leaseExpiresAt = now + this.config.leaseDurationMs;
          job.updatedAt = now;
        }
        this.scheduleSave();
      }
    }, this.config.heartbeatIntervalMs);

    // Expired lease reaper
    const reaperTimer = setInterval(() => {
      this.reapExpiredLeases();
    }, this.config.reaperIntervalMs);

    this.timers.push(pollTimer, hbTimer, reaperTimer);
  }

  public stopAll(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.flushToDisk();
  }

  private emitLog(
    level: 'INFO' | 'WARN' | 'ERROR',
    message: string,
    extra: Partial<Omit<StructuredLog, 'id' | 'timestamp' | 'level' | 'message'>> = {}
  ): void {
    this.logs.unshift({
      id: this.nextLogId++,
      timestamp: new Date().toISOString(),
      level,
      message,
      ...extra,
    });
    if (this.logs.length > 250) this.logs.length = 250;
  }

  private appendEvent(
    jobId: string,
    eventType: string,
    fromStatus: string | null,
    toStatus: string | null,
    workerId: string | null,
    fencingToken: number | null,
    attempt: number | null,
    detail: string,
    now = Date.now()
  ): void {
    this.events.push({
      id: this.nextEventId++,
      jobId,
      eventType,
      fromStatus,
      toStatus,
      workerId,
      fencingToken,
      attempt,
      detail,
      createdAt: now,
    });
    if (this.events.length > 2000) {
      this.events = this.events.slice(-2000);
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushToDisk();
    }, 120);
  }

  private flushToDisk(): void {
    try {
      const snapshot: PersistedState = {
        jobs: Array.from(this.jobs.values()),
        workflows: Array.from(this.workflows.values()),
        dependencies: this.dependencies,
        events: this.events,
        payments: this.payments,
        nextEventId: this.nextEventId,
        counters: { ...this.counters },
      };
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf-8');
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      console.error('Failed to persist RelayQ state:', err);
    }
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as PersistedState;
      for (const j of raw.jobs || []) this.jobs.set(j.id, j);
      for (const w of raw.workflows || []) this.workflows.set(w.id, w);
      this.dependencies = raw.dependencies || [];
      this.events = raw.events || [];
      this.payments = raw.payments || [];
      this.nextEventId = raw.nextEventId || this.events.length + 1;
      if (raw.counters) Object.assign(this.counters, raw.counters);
    } catch (err) {
      console.error('Could not load persisted RelayQ state; starting fresh:', err);
    }
  }

  public resetStore(): void {
    for (const w of this.workers.values()) {
      for (const active of w.activeJobs.values()) active.cancelToken.cancelled = true;
      w.activeJobs.clear();
      w.claimedCount = 0;
      w.completedCount = 0;
      w.fencedCount = 0;
      w.state = 'ONLINE';
      w.freezeUntil = null;
    }
    this.jobs.clear();
    this.workflows.clear();
    this.dependencies = [];
    this.events = [];
    this.payments = [];
    this.logs = [];
    this.rateBuckets.clear();
    this.nextEventId = 1;
    Object.keys(this.counters).forEach((k) => {
      (this.counters as Record<string, number>)[k] = 0;
    });
    this.redisOnline = true;
    this.flushToDisk();
    this.emitLog('INFO', 'State store reset cleanly');
  }

  // Optional Redis wakeup signal
  private notifyWakeup(): void {
    if (!this.redisOnline) {
      this.counters.redisErrors++;
      const now = Date.now();
      if (now - this.lastRedisWarnAt > 5000) {
        this.lastRedisWarnAt = now;
        this.emitLog('WARN', 'Redis wakeup publish failed; workers will fall back to DB polling (300ms)');
      }
      return;
    }
    for (const worker of this.workers.values()) {
      if (worker.state === 'ONLINE') worker.wakePending = true;
    }
  }

  // Optional Redis fail-open rate limiter
  public checkRateLimit(clientKey: string): { allowed: boolean; status: 'enforced' | 'degraded-bypass'; remaining: number; limit: number } {
    const limit = this.config.rateLimitPerMinute;
    if (!this.redisOnline) {
      this.counters.redisErrors++;
      this.counters.rateLimitBypassed++;
      return { allowed: true, status: 'degraded-bypass', remaining: limit, limit };
    }
    const now = Date.now();
    const bucketKey = `${clientKey}:${Math.floor(now / 60000)}`;
    const existing = this.rateBuckets.get(bucketKey);
    if (!existing || existing.expiresAt <= now) {
      this.rateBuckets.set(bucketKey, { count: 1, expiresAt: now + 65000 });
      return { allowed: true, status: 'enforced', remaining: Math.max(0, limit - 1), limit };
    }
    existing.count++;
    const remaining = Math.max(0, limit - existing.count);
    return { allowed: existing.count <= limit, status: 'enforced', remaining, limit };
  }

  public setRedisOnline(online: boolean): void {
    this.redisOnline = online;
    this.emitLog(
      online ? 'INFO' : 'WARN',
      online
        ? 'Redis restored: pub/sub wake-up and fixed-window rate limiting active'
        : 'Redis marked OFFLINE: rate limiter failing open, workers using bounded polling'
    );
  }

  public controlWorker(workerId: string, action: 'kill' | 'freeze' | 'drain' | 'start', freezeMs = 9500): WorkerRuntimeInfo {
    const worker = this.workers.get(workerId);
    if (!worker) throw new HttpError(404, 'not_found', `Worker not found: ${workerId}`);

    if (action === 'kill') {
      // Simulate SIGKILL: drop local references & stop heartbeats immediately without releasing DB leases!
      for (const active of worker.activeJobs.values()) {
        active.cancelToken.cancelled = true;
      }
      worker.activeJobs.clear();
      worker.state = 'KILLED';
      worker.freezeUntil = null;
      this.emitLog('ERROR', `Simulated SIGKILL on ${workerId}; active leases left to expire`, { workerId });
    } else if (action === 'freeze') {
      // Simulate GC pause: worker stalls heartbeats and delays commit past lease expiry
      worker.state = 'FROZEN';
      worker.freezeUntil = Date.now() + freezeMs;
      this.emitLog('WARN', `Simulated GC pause on ${workerId} for ${freezeMs}ms (heartbeats paused)`, { workerId });
    } else if (action === 'drain') {
      worker.state = 'DRAINING';
      this.emitLog('INFO', `Graceful shutdown (SIGTERM) started on ${workerId}; stopped claiming new jobs`, { workerId });
      if (worker.activeJobs.size === 0) {
        worker.state = 'STOPPED';
      }
    } else if (action === 'start') {
      worker.state = 'ONLINE';
      worker.freezeUntil = null;
      worker.wakePending = true;
      this.emitLog('INFO', `Worker ${workerId} started and ready to claim jobs`, { workerId });
    }
    return this.toWorkerInfo(worker);
  }

  private toWorkerInfo(w: WorkerInternal): WorkerRuntimeInfo {
    return {
      id: w.id,
      state: w.state,
      concurrency: w.concurrency,
      activeJobIds: Array.from(w.activeJobs.keys()),
      claimedCount: w.claimedCount,
      completedCount: w.completedCount,
      fencedCount: w.fencedCount,
      freezeUntil: w.freezeUntil,
      lastPollAt: w.lastPollAt,
      lastHeartbeatAt: w.lastHeartbeatAt,
    };
  }

  public computeBackoffDelay(attempt: number): number {
    const exp = Math.max(0, Math.min(attempt - 1, 20));
    const cap = Math.min(this.config.maxDelayMs, this.config.baseDelayMs * Math.pow(2, exp));
    const fixedPart = cap * (1 - this.config.jitterRatio);
    const jitterPart = cap * this.config.jitterRatio * Math.random();
    return Math.max(150, Math.round(fixedPart + jitterPart));
  }

  public submitJob(input: {
    type: string;
    payload?: Record<string, unknown>;
    priority?: number;
    maxAttempts?: number;
    runAt?: number;
    idempotencyKey?: string | null;
    requestId?: string;
  }): { job: JobRecord; deduplicated: boolean } {
    if (!VALID_TYPES.has(input.type)) {
      throw new HttpError(400, 'bad_request', `Unsupported job type: ${input.type}`);
    }
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
    const priority = Number.isInteger(input.priority) ? Math.max(-100, Math.min(100, input.priority!)) : 0;
    const maxAttempts = Number.isInteger(input.maxAttempts) ? Math.max(1, Math.min(20, input.maxAttempts!)) : 3;
    const idempotencyKey = input.idempotencyKey && input.idempotencyKey.trim() ? input.idempotencyKey.trim() : null;
    const payloadHash = sha256(`${input.type}|${JSON.stringify(payload)}|${priority}|${maxAttempts}`);

    if (idempotencyKey) {
      for (const existing of this.jobs.values()) {
        if (existing.idempotencyKey === idempotencyKey) {
          if (existing.payloadHash !== payloadHash) {
            throw new HttpError(409, 'conflict', 'Idempotency-Key already used with a different payload');
          }
          this.emitLog('INFO', `Idempotent replay returned existing job`, {
            jobId: existing.id,
            requestId: input.requestId,
          });
          return { job: existing, deduplicated: true };
        }
      }
    }

    const now = Date.now();
    const id = crypto.randomUUID();
    const job: JobRecord = {
      id,
      workflowId: null,
      stepKey: null,
      type: input.type as JobType,
      status: 'PENDING',
      payload,
      result: null,
      priority,
      attempt: 0,
      maxAttempts,
      availableAt: input.runAt && input.runAt > now ? input.runAt : now,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      fencingToken: 0,
      idempotencyKey,
      payloadHash,
      lastError: null,
      createdAt: now,
      startedAt: null,
      updatedAt: now,
      completedAt: null,
    };

    this.jobs.set(id, job);
    this.counters.submitted++;
    this.appendEvent(id, 'JOB_SUBMITTED', null, 'PENDING', null, 0, 0, 'Submitted via REST API', now);
    this.emitLog('INFO', `Submitted job type=${job.type}`, { jobId: id, requestId: input.requestId });
    this.notifyWakeup();
    this.scheduleSave();

    return { job, deduplicated: false };
  }

  public submitWorkflow(input: {
    name: string;
    steps: Array<{
      stepKey: string;
      type: string;
      payload?: Record<string, unknown>;
      dependsOn?: string[];
      priority?: number;
      maxAttempts?: number;
    }>;
    idempotencyKey?: string | null;
    requestId?: string;
  }): { workflow: WorkflowRecord; steps: JobRecord[]; deduplicated: boolean } {
    if (!input.name || !input.name.trim()) {
      throw new HttpError(400, 'bad_request', 'Workflow name is required');
    }
    this.validateDag(input.steps);

    const idempotencyKey = input.idempotencyKey && input.idempotencyKey.trim() ? input.idempotencyKey.trim() : null;
    const payloadHash = sha256(`${input.name}|${JSON.stringify(input.steps)}`);

    if (idempotencyKey) {
      for (const existing of this.workflows.values()) {
        if (existing.idempotencyKey === idempotencyKey) {
          if (existing.payloadHash !== payloadHash) {
            throw new HttpError(409, 'conflict', 'Idempotency-Key already used with a different workflow definition');
          }
          const steps = this.getWorkflowSteps(existing.id);
          return { workflow: existing, steps, deduplicated: true };
        }
      }
    }

    const now = Date.now();
    const workflowId = crypto.randomUUID();
    const workflow: WorkflowRecord = {
      id: workflowId,
      name: input.name.trim(),
      status: 'PENDING',
      idempotencyKey,
      payloadHash,
      totalSteps: input.steps.length,
      completedSteps: 0,
      failedSteps: 0,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.workflows.set(workflowId, workflow);

    const stepKeyToJobId = new Map<string, string>();
    const createdJobs: JobRecord[] = [];
    let hasRoot = false;

    for (const s of input.steps) {
      const jobId = crypto.randomUUID();
      stepKeyToJobId.set(s.stepKey, jobId);
      const deps = s.dependsOn ?? [];
      const initialStatus: JobStatus = deps.length === 0 ? 'PENDING' : 'BLOCKED';
      if (initialStatus === 'PENDING') hasRoot = true;
      const payload = s.payload && typeof s.payload === 'object' ? s.payload : {};
      const job: JobRecord = {
        id: jobId,
        workflowId,
        stepKey: s.stepKey,
        type: s.type as JobType,
        status: initialStatus,
        payload,
        result: null,
        priority: s.priority ?? 0,
        attempt: 0,
        maxAttempts: s.maxAttempts ?? 3,
        availableAt: now,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        fencingToken: 0,
        idempotencyKey: `wf:${workflowId}:step:${s.stepKey}`,
        payloadHash: sha256(`${s.type}|${JSON.stringify(payload)}`),
        lastError: null,
        createdAt: now,
        startedAt: null,
        updatedAt: now,
        completedAt: null,
      };
      this.jobs.set(jobId, job);
      createdJobs.push(job);
      this.counters.submitted++;
      this.appendEvent(jobId, 'JOB_SUBMITTED', null, initialStatus, null, 0, 0, `Workflow step ${s.stepKey}`, now);
    }

    for (const s of input.steps) {
      const jobId = stepKeyToJobId.get(s.stepKey)!;
      for (const dep of s.dependsOn ?? []) {
        this.dependencies.push({ jobId, dependsOnJobId: stepKeyToJobId.get(dep)! });
      }
    }

    this.emitLog('INFO', `Submitted workflow "${workflow.name}" (${workflow.totalSteps} steps)`, {
      workflowId,
      requestId: input.requestId,
    });
    if (hasRoot) this.notifyWakeup();
    this.scheduleSave();

    return { workflow, steps: createdJobs, deduplicated: false };
  }

  private validateDag(
    steps: Array<{ stepKey: string; type: string; dependsOn?: string[] }>
  ): void {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new HttpError(400, 'bad_request', 'Workflow must contain at least one step');
    }
    const keys = new Set<string>();
    for (const s of steps) {
      if (!s.stepKey || !s.stepKey.trim()) {
        throw new HttpError(400, 'bad_request', 'Every step must have a non-blank stepKey');
      }
      if (!VALID_TYPES.has(s.type)) {
        throw new HttpError(400, 'bad_request', `Unsupported job type: ${s.type}`);
      }
      if (keys.has(s.stepKey)) {
        throw new HttpError(400, 'bad_request', `Duplicate stepKey: ${s.stepKey}`);
      }
      keys.add(s.stepKey);
    }

    const inDegree = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const k of keys) {
      inDegree.set(k, 0);
      adj.set(k, []);
    }

    for (const s of steps) {
      const seen = new Set<string>();
      for (const dep of s.dependsOn ?? []) {
        if (!keys.has(dep)) {
          throw new HttpError(400, 'bad_request', `Unknown dependency '${dep}' on step '${s.stepKey}'`);
        }
        if (dep === s.stepKey) {
          throw new HttpError(400, 'bad_request', `Step '${s.stepKey}' cannot depend on itself`);
        }
        if (!seen.has(dep)) {
          seen.add(dep);
          adj.get(dep)!.push(s.stepKey);
          inDegree.set(s.stepKey, (inDegree.get(s.stepKey) ?? 0) + 1);
        }
      }
    }

    const queue: string[] = [];
    for (const [k, deg] of inDegree.entries()) {
      if (deg === 0) queue.push(k);
    }

    let visited = 0;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      visited++;
      for (const next of adj.get(cur) ?? []) {
        const rem = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, rem);
        if (rem === 0) queue.push(next);
      }
    }

    if (visited !== keys.size) {
      throw new HttpError(400, 'bad_request', 'Workflow dependency graph contains a cycle (rejected by Kahn sort)');
    }
  }

  public cancelJob(id: string): JobRecord {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, 'not_found', `Job not found: ${id}`);
    if (isTerminal(job.status)) {
      throw new HttpError(409, 'invalid_transition', `Cannot cancel job in terminal status: ${job.status}`);
    }
    const now = Date.now();
    const prev = job.status;
    job.status = 'CANCELLED';
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.fencingToken++;
    job.completedAt = now;
    job.updatedAt = now;
    this.counters.cancelled++;
    this.appendEvent(id, 'JOB_CANCELLED', prev, 'CANCELLED', null, job.fencingToken, job.attempt, 'Cancelled via API', now);
    this.emitLog('INFO', `Cancelled job (token bumped to ${job.fencingToken})`, { jobId: id, fencingToken: job.fencingToken });
    if (job.workflowId) this.recomputeWorkflow(job.workflowId, now);
    this.scheduleSave();
    return job;
  }

  public cancelWorkflow(id: string): { workflow: WorkflowRecord; steps: JobRecord[] } {
    const wf = this.workflows.get(id);
    if (!wf) throw new HttpError(404, 'not_found', `Workflow not found: ${id}`);
    const now = Date.now();
    if (wf.status === 'PENDING' || wf.status === 'RUNNING') {
      wf.status = 'CANCELLED';
      wf.completedAt = now;
      wf.updatedAt = now;
    }
    for (const job of this.jobs.values()) {
      if (job.workflowId === id && !isTerminal(job.status)) {
        const prev = job.status;
        job.status = 'CANCELLED';
        job.leaseOwner = null;
        job.leaseToken = null;
        job.leaseExpiresAt = null;
        job.fencingToken++;
        job.completedAt = now;
        job.updatedAt = now;
        this.counters.cancelled++;
        this.appendEvent(job.id, 'JOB_CANCELLED', prev, 'CANCELLED', null, job.fencingToken, job.attempt, 'Workflow cancelled', now);
      }
    }
    this.scheduleSave();
    return { workflow: wf, steps: this.getWorkflowSteps(id) };
  }

  public replayDeadLetter(id: string): JobRecord {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, 'not_found', `Job not found: ${id}`);
    if (job.status !== 'DEAD_LETTER') {
      throw new HttpError(409, 'invalid_transition', `Only DEAD_LETTER jobs can be replayed; current status=${job.status}`);
    }
    const now = Date.now();
    job.status = 'PENDING';
    job.attempt = 0;
    job.availableAt = now;
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.fencingToken++;
    job.lastError = null;
    job.startedAt = null;
    job.completedAt = null;
    job.updatedAt = now;
    this.counters.replayed++;
    this.appendEvent(id, 'JOB_REPLAYED', 'DEAD_LETTER', 'PENDING', null, job.fencingToken, 0, 'Replayed from DLQ', now);
    this.emitLog('INFO', `Replayed job from DLQ (token=${job.fencingToken})`, { jobId: id, fencingToken: job.fencingToken });
    if (job.workflowId) this.recomputeWorkflow(job.workflowId, now);
    this.notifyWakeup();
    this.scheduleSave();
    return job;
  }

  public chargePayment(input: {
    idempotencyKey: string;
    customerId: string;
    amountCents: number;
    currency?: string;
    jobId?: string | null;
    fencingToken?: number | null;
  }): { entry: PaymentEntry; duplicatePrevented: boolean } {
    if (!input.idempotencyKey || !input.idempotencyKey.trim()) {
      throw new HttpError(400, 'bad_request', 'idempotencyKey is required');
    }
    if (!input.amountCents || input.amountCents <= 0) {
      throw new HttpError(400, 'bad_request', 'amountCents must be positive');
    }
    const key = input.idempotencyKey.trim();
    const existing = this.payments.find((p) => p.idempotencyKey === key);
    if (existing) {
      this.counters.duplicatePaymentsPrevented++;
      this.emitLog('WARN', `Duplicate payment prevented by idempotencyKey=${key}`, {
        jobId: input.jobId ?? undefined,
        fencingToken: input.fencingToken ?? undefined,
      });
      return { entry: existing, duplicatePrevented: true };
    }
    const entry: PaymentEntry = {
      id: crypto.randomUUID(),
      idempotencyKey: key,
      jobId: input.jobId ?? null,
      fencingToken: input.fencingToken ?? null,
      customerId: input.customerId || 'cust-demo',
      amountCents: Math.round(input.amountCents),
      currency: (input.currency || 'USD').toUpperCase(),
      status: 'CHARGED',
      createdAt: Date.now(),
    };
    this.payments.unshift(entry);
    this.emitLog('INFO', `Payment charged ${entry.amountCents} ${entry.currency} for ${entry.customerId} (key=${key})`, {
      jobId: input.jobId ?? undefined,
      fencingToken: input.fencingToken ?? undefined,
    });
    this.scheduleSave();
    return { entry, duplicatePrevented: false };
  }

  // Atomic claim emulating PostgreSQL FOR UPDATE SKIP LOCKED
  private claimAndDispatch(worker: WorkerInternal, now: number): void {
    const freeSlots = worker.concurrency - worker.activeJobs.size;
    if (freeSlots <= 0) return;

    const candidates = Array.from(this.jobs.values())
      .filter((j) => (j.status === 'PENDING' || j.status === 'RETRY_SCHEDULED') && j.availableAt <= now)
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        if (a.availableAt !== b.availableAt) return a.availableAt - b.availableAt;
        return a.createdAt - b.createdAt;
      })
      .slice(0, freeSlots);

    for (const job of candidates) {
      const prev = job.status;
      if (!VALID_TRANSITIONS[prev].includes('RUNNING')) continue;
      job.status = 'RUNNING';
      job.attempt++;
      job.leaseOwner = worker.id;
      job.leaseToken = crypto.randomUUID();
      job.fencingToken++;
      job.leaseExpiresAt = now + this.config.leaseDurationMs;
      if (job.startedAt === null) job.startedAt = now;
      job.updatedAt = now;

      worker.claimedCount++;
      this.counters.claimed++;

      const cancelToken = { cancelled: false };
      worker.activeJobs.set(job.id, {
        jobId: job.id,
        fencingToken: job.fencingToken,
        attempt: job.attempt,
        workflowId: job.workflowId,
        cancelToken,
      });

      this.appendEvent(
        job.id,
        'JOB_CLAIMED',
        prev,
        'RUNNING',
        worker.id,
        job.fencingToken,
        job.attempt,
        `Lease expires in ${this.config.leaseDurationMs}ms`,
        now
      );
      if (job.workflowId) this.recomputeWorkflow(job.workflowId, now);

      this.emitLog('INFO', `Claimed job type=${job.type}`, {
        workerId: worker.id,
        jobId: job.id,
        workflowId: job.workflowId ?? undefined,
        fencingToken: job.fencingToken,
        attempt: job.attempt,
      });
      this.scheduleSave();

      // Run handler asynchronously on the worker
      void this.executeJob(worker, { ...job }, cancelToken);
    }
  }

  private async waitWhileFrozen(worker: WorkerInternal): Promise<boolean> {
    while (worker.state === 'FROZEN' && worker.freezeUntil && Date.now() < worker.freezeUntil) {
      await sleep(150);
      if ((worker.state as WorkerState) === 'KILLED') return false;
    }
    return (worker.state as WorkerState) !== 'KILLED';
  }

  private async executeJob(
    worker: WorkerInternal,
    snapshot: JobRecord,
    cancelToken: { cancelled: boolean }
  ): Promise<void> {
    try {
      const result = await this.runHandler(snapshot, worker.id, cancelToken);
      if (!(await this.waitWhileFrozen(worker))) return;
      this.completeSuccess(worker, snapshot, result);
    } catch (err) {
      if (!(await this.waitWhileFrozen(worker))) return;
      this.completeFailure(worker, snapshot, err instanceof Error ? err.message : String(err));
    } finally {
      worker.activeJobs.delete(snapshot.id);
      if (worker.state === 'DRAINING' && worker.activeJobs.size === 0) {
        worker.state = 'STOPPED';
        this.emitLog('INFO', `Worker ${worker.id} drained cleanly and stopped`, { workerId: worker.id });
      }
    }
  }

  private async runHandler(
    job: JobRecord,
    workerId: string,
    cancelToken: { cancelled: boolean }
  ): Promise<Record<string, unknown>> {
    const p = job.payload;
    if (job.type === 'ECHO') {
      await sleep(40 + Math.floor(Math.random() * 60));
      return { echo: p, handledBy: workerId, fencingToken: job.fencingToken, attempt: job.attempt };
    }
    if (job.type === 'SLEEP') {
      const durationMs = Math.max(200, Math.min(Number(p.durationMs ?? 2500), 30000));
      await sleep(durationMs);
      return { sleptMs: durationMs, worker: workerId, attempt: job.attempt };
    }
    if (job.type === 'FAIL_THEN_SUCCEED') {
      await sleep(120);
      const succeedOnAttempt = Number(p.succeedOnAttempt ?? 3);
      if (job.attempt < succeedOnAttempt) {
        throw new Error(`Simulated transient failure on attempt ${job.attempt} (succeeds on ${succeedOnAttempt})`);
      }
      return { succeededOnAttempt: job.attempt, worker: workerId };
    }
    if (job.type === 'CHARGE_PAYMENT') {
      const customerId = String(p.customerId ?? 'cust-demo');
      const amountCents = Number(p.amountCents ?? 2999);
      const currency = String(p.currency ?? 'USD');
      const paymentKey = p.paymentIdempotencyKey ? String(p.paymentIdempotencyKey) : `job:${job.id}`;

      const charge = this.chargePayment({
        idempotencyKey: paymentKey,
        customerId,
        amountCents,
        currency,
        jobId: job.id,
        fencingToken: job.fencingToken,
      });

      const pauseMs = Math.min(Number(p.simulateCrashAfterChargeMs ?? 0), 30000);
      if (pauseMs > 0) {
        const end = Date.now() + pauseMs;
        while (Date.now() < end) {
          if (cancelToken.cancelled) break;
          await sleep(120);
        }
      }

      return {
        paymentId: charge.entry.id,
        idempotencyKey: charge.entry.idempotencyKey,
        amountCents: charge.entry.amountCents,
        currency: charge.entry.currency,
        duplicatePrevented: charge.duplicatePrevented,
      };
    }
    if (job.type === 'RESERVE_INVENTORY') {
      await sleep(450);
      return { reserved: true, sku: String(p.sku ?? 'SKU-DEMO'), quantity: Number(p.quantity ?? 1), worker: workerId };
    }
    if (job.type === 'SEND_RECEIPT') {
      await sleep(350);
      return { sent: true, email: String(p.email ?? 'buyer@example.com'), worker: workerId };
    }
    throw new Error(`No handler for job type: ${job.type}`);
  }

  private completeSuccess(worker: WorkerInternal, claim: JobRecord, result: Record<string, unknown>): void {
    const now = Date.now();
    const job = this.jobs.get(claim.id);
    if (
      !job ||
      job.status !== 'RUNNING' ||
      job.leaseOwner !== worker.id ||
      job.fencingToken !== claim.fencingToken
    ) {
      worker.fencedCount++;
      this.counters.fencedCommits++;
      this.appendEvent(
        claim.id,
        'FENCED_COMMIT_REJECTED',
        job?.status ?? 'MISSING',
        job?.status ?? 'MISSING',
        worker.id,
        claim.fencingToken,
        claim.attempt,
        `Rejected stale commit (worker token=${claim.fencingToken}, db token=${job?.fencingToken ?? 'n/a'})`,
        now
      );
      this.emitLog(
        'WARN',
        `Fenced commit REJECTED: stale token=${claim.fencingToken} vs current db token=${job?.fencingToken}`,
        { workerId: worker.id, jobId: claim.id, fencingToken: claim.fencingToken, attempt: claim.attempt }
      );
      this.scheduleSave();
      return;
    }

    job.status = 'SUCCEEDED';
    job.result = result;
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.lastError = null;
    job.completedAt = now;
    job.updatedAt = now;
    worker.completedCount++;
    this.counters.succeeded++;

    this.appendEvent(job.id, 'JOB_SUCCEEDED', 'RUNNING', 'SUCCEEDED', worker.id, claim.fencingToken, claim.attempt, 'Completed', now);
    this.emitLog('INFO', `Job succeeded`, {
      workerId: worker.id,
      jobId: job.id,
      workflowId: job.workflowId ?? undefined,
      fencingToken: claim.fencingToken,
      attempt: claim.attempt,
    });

    if (job.workflowId) {
      const unlocked = this.unlockReadyDependents(job.id, job.stepKey, worker.id, now);
      this.recomputeWorkflow(job.workflowId, now);
      if (unlocked > 0) this.notifyWakeup();
    }
    this.scheduleSave();
  }

  private completeFailure(worker: WorkerInternal, claim: JobRecord, message: string): void {
    const now = Date.now();
    const job = this.jobs.get(claim.id);
    if (
      !job ||
      job.status !== 'RUNNING' ||
      job.leaseOwner !== worker.id ||
      job.fencingToken !== claim.fencingToken
    ) {
      worker.fencedCount++;
      this.counters.fencedCommits++;
      this.appendEvent(
        claim.id,
        'FENCED_COMMIT_REJECTED',
        job?.status ?? 'MISSING',
        job?.status ?? 'MISSING',
        worker.id,
        claim.fencingToken,
        claim.attempt,
        `Rejected stale failure commit (worker token=${claim.fencingToken}, db token=${job?.fencingToken ?? 'n/a'})`,
        now
      );
      this.scheduleSave();
      return;
    }

    if (job.attempt < job.maxAttempts) {
      const delay = this.computeBackoffDelay(job.attempt);
      job.status = 'RETRY_SCHEDULED';
      job.availableAt = now + delay;
      job.leaseOwner = null;
      job.leaseToken = null;
      job.leaseExpiresAt = null;
      job.lastError = message;
      job.updatedAt = now;
      this.counters.retried++;
      this.appendEvent(
        job.id,
        'JOB_RETRY_SCHEDULED',
        'RUNNING',
        'RETRY_SCHEDULED',
        worker.id,
        claim.fencingToken,
        claim.attempt,
        `Retry in ${delay}ms: ${message}`,
        now
      );
      this.emitLog('WARN', `Retry scheduled in ${delay}ms (attempt ${job.attempt}/${job.maxAttempts})`, {
        workerId: worker.id,
        jobId: job.id,
        fencingToken: claim.fencingToken,
        attempt: claim.attempt,
      });
    } else {
      job.status = 'DEAD_LETTER';
      job.leaseOwner = null;
      job.leaseToken = null;
      job.leaseExpiresAt = null;
      job.lastError = message;
      job.completedAt = now;
      job.updatedAt = now;
      this.counters.deadLettered++;
      this.appendEvent(job.id, 'JOB_DEAD_LETTERED', 'RUNNING', 'DEAD_LETTER', worker.id, claim.fencingToken, claim.attempt, message, now);
      this.emitLog('ERROR', `Moved to DEAD_LETTER after ${job.attempt} attempts: ${message}`, {
        workerId: worker.id,
        jobId: job.id,
        fencingToken: claim.fencingToken,
        attempt: claim.attempt,
      });
      if (job.workflowId) this.recomputeWorkflow(job.workflowId, now);
    }
    this.scheduleSave();
  }

  private reapExpiredLeases(): void {
    const now = Date.now();
    let recovered = 0;

    for (const job of this.jobs.values()) {
      if (job.status !== 'RUNNING' || job.leaseExpiresAt === null || job.leaseExpiresAt > now) continue;
      const prevOwner = job.leaseOwner;
      const prevToken = job.fencingToken;
      job.fencingToken++;
      job.leaseOwner = null;
      job.leaseToken = null;
      job.leaseExpiresAt = null;
      job.updatedAt = now;

      if (job.attempt < job.maxAttempts) {
        const delay = Math.min(this.computeBackoffDelay(job.attempt), 1500);
        job.status = 'RETRY_SCHEDULED';
        job.availableAt = now + delay;
        job.lastError = `Lease expired (owner=${prevOwner})`;
        this.counters.leasesExpired++;
        this.appendEvent(
          job.id,
          'JOB_LEASE_EXPIRED',
          'RUNNING',
          'RETRY_SCHEDULED',
          prevOwner,
          job.fencingToken,
          job.attempt,
          `Reaped expired lease; bumped token ${prevToken} -> ${job.fencingToken}, retry in ${delay}ms`,
          now
        );
        this.emitLog('WARN', `Reaped expired lease (token ${prevToken} -> ${job.fencingToken}); scheduled retry in ${delay}ms`, {
          jobId: job.id,
          workerId: prevOwner ?? undefined,
          fencingToken: job.fencingToken,
          attempt: job.attempt,
        });
      } else {
        job.status = 'DEAD_LETTER';
        job.lastError = `Lease expired and max attempts reached (owner=${prevOwner})`;
        job.completedAt = now;
        this.counters.leasesExpired++;
        this.counters.deadLettered++;
        this.appendEvent(
          job.id,
          'JOB_LEASE_EXPIRED',
          'RUNNING',
          'DEAD_LETTER',
          prevOwner,
          job.fencingToken,
          job.attempt,
          `Reaped expired lease to DEAD_LETTER (max attempts=${job.maxAttempts})`,
          now
        );
        if (job.workflowId) this.recomputeWorkflow(job.workflowId, now);
      }
      recovered++;
    }

    if (recovered > 0) {
      this.notifyWakeup();
      this.scheduleSave();
    }
  }

  private unlockReadyDependents(completedJobId: string, stepKey: string | null, workerId: string, now: number): number {
    const candidateIds = this.dependencies
      .filter((d) => d.dependsOnJobId === completedJobId)
      .map((d) => d.jobId);
    let unlocked = 0;

    for (const childId of candidateIds) {
      const child = this.jobs.get(childId);
      if (!child || child.status !== 'BLOCKED') continue;
      const allPrereqsDone = this.dependencies
        .filter((d) => d.jobId === childId)
        .every((d) => this.jobs.get(d.dependsOnJobId)?.status === 'SUCCEEDED');
      if (allPrereqsDone) {
        child.status = 'PENDING';
        child.availableAt = now;
        child.updatedAt = now;
        unlocked++;
        this.appendEvent(
          child.id,
          'JOB_UNLOCKED',
          'BLOCKED',
          'PENDING',
          workerId,
          child.fencingToken,
          child.attempt,
          `Unlocked by ${stepKey ?? completedJobId}`,
          now
        );
        this.emitLog('INFO', `Unlocked dependent step ${child.stepKey}`, {
          jobId: child.id,
          workflowId: child.workflowId ?? undefined,
          workerId,
        });
      }
    }
    return unlocked;
  }

  private recomputeWorkflow(workflowId: string, now: number): void {
    const wf = this.workflows.get(workflowId);
    if (!wf) return;
    const steps = this.getWorkflowSteps(workflowId);
    const succeeded = steps.filter((s) => s.status === 'SUCCEEDED').length;
    const deadLettered = steps.filter((s) => s.status === 'DEAD_LETTER').length;
    const cancelled = steps.filter((s) => s.status === 'CANCELLED').length;
    const active = steps.filter((s) => ['RUNNING', 'PENDING', 'RETRY_SCHEDULED'].includes(s.status)).length;

    wf.completedSteps = succeeded;
    wf.failedSteps = deadLettered;
    if (wf.status !== 'CANCELLED') {
      if (succeeded === steps.length) {
        wf.status = 'SUCCEEDED';
        wf.completedAt = wf.completedAt ?? now;
      } else if (deadLettered > 0) {
        wf.status = 'FAILED';
        wf.completedAt = wf.completedAt ?? now;
      } else if (cancelled === steps.length) {
        wf.status = 'CANCELLED';
        wf.completedAt = wf.completedAt ?? now;
      } else if (active > 0) {
        wf.status = 'RUNNING';
        wf.completedAt = null;
      }
    }
    wf.updatedAt = now;
  }

  // Query APIs
  public listJobs(statusFilter?: string): JobRecord[] {
    const now = Date.now();
    return Array.from(this.jobs.values())
      .filter((j) => {
        if (!statusFilter || statusFilter === 'ALL') return true;
        if (statusFilter === 'ELIGIBLE') {
          return (j.status === 'PENDING' || j.status === 'RETRY_SCHEDULED') && j.availableAt <= now;
        }
        return j.status === statusFilter;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  public getJob(id: string): JobRecord {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, 'not_found', `Job not found: ${id}`);
    return job;
  }

  public getJobEvents(id: string): JobEventRecord[] {
    this.getJob(id);
    return this.events.filter((e) => e.jobId === id).sort((a, b) => a.id - b.id);
  }

  public listWorkflows(): Array<{ workflow: WorkflowRecord; steps: JobRecord[]; dependencies: JobDependency[] }> {
    return Array.from(this.workflows.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((workflow) => {
        const steps = this.getWorkflowSteps(workflow.id);
        const stepIds = new Set(steps.map((s) => s.id));
        return {
          workflow,
          steps,
          dependencies: this.dependencies.filter((d) => stepIds.has(d.jobId)),
        };
      });
  }

  public getWorkflowSteps(workflowId: string): JobRecord[] {
    return Array.from(this.jobs.values())
      .filter((j) => j.workflowId === workflowId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  public listPayments(): PaymentEntry[] {
    return this.payments;
  }

  public listLogs(): StructuredLog[] {
    return this.logs;
  }

  public listWorkers(): WorkerRuntimeInfo[] {
    return Array.from(this.workers.values()).map((w) => this.toWorkerInfo(w));
  }

  public getMetrics(): MetricsSnapshot {
    const now = Date.now();
    const all = Array.from(this.jobs.values());
    const eligibleJobs = all.filter(
      (j) => (j.status === 'PENDING' || j.status === 'RETRY_SCHEDULED') && j.availableAt <= now
    ).length;
    const runningJobs = all.filter((j) => j.status === 'RUNNING').length;
    const deadLetterJobs = all.filter((j) => j.status === 'DEAD_LETTER').length;

    // Formal definitions matching docs/BENCHMARKS.md
    const echoSamples = all.filter(
      (j) =>
        j.type === 'ECHO' &&
        j.status === 'SUCCEEDED' &&
        j.attempt === 1 &&
        j.workflowId === null &&
        j.startedAt !== null &&
        j.completedAt !== null
    );
    const queueWaits = echoSamples.map((j) => Math.max(0, j.startedAt! - j.createdAt)).sort((a, b) => a - b);
    const e2es = echoSamples.map((j) => Math.max(0, j.completedAt! - j.createdAt)).sort((a, b) => a - b);

    let effectiveJobsPerSec: number | null = null;
    if (echoSamples.length >= 2) {
      const minCreated = Math.min(...echoSamples.map((j) => j.createdAt));
      const maxCompleted = Math.max(...echoSamples.map((j) => j.completedAt!));
      const spanSec = (maxCompleted - minCreated) / 1000;
      if (spanSec > 0.05) {
        effectiveJobsPerSec = Number((echoSamples.length / spanSec).toFixed(2));
      }
    }

    return {
      jobsSubmittedTotal: this.counters.submitted,
      jobsClaimedTotal: this.counters.claimed,
      jobsSucceededTotal: this.counters.succeeded,
      jobsRetriedTotal: this.counters.retried,
      jobsDeadLetteredTotal: this.counters.deadLettered,
      jobsCancelledTotal: this.counters.cancelled,
      jobsReplayedTotal: this.counters.replayed,
      fencedCommitsTotal: this.counters.fencedCommits,
      leasesExpiredTotal: this.counters.leasesExpired,
      duplicatePaymentsPreventedTotal: this.counters.duplicatePaymentsPrevented,
      redisErrorsTotal: this.counters.redisErrors,
      rateLimitBypassedTotal: this.counters.rateLimitBypassed,
      eligibleJobs,
      runningJobs,
      deadLetterJobs,
      queueWaitP50Ms: percentile(queueWaits, 50),
      queueWaitP95Ms: percentile(queueWaits, 95),
      e2eP50Ms: percentile(e2es, 50),
      e2eP95Ms: percentile(e2es, 95),
      effectiveJobsPerSec,
      sampleEchoCount: echoSamples.length,
    };
  }

  public getPrometheusText(): string {
    const m = this.getMetrics();
    return [
      '# HELP relayq_jobs_submitted_total Total jobs submitted',
      '# TYPE relayq_jobs_submitted_total counter',
      `relayq_jobs_submitted_total ${m.jobsSubmittedTotal}`,
      `relayq_jobs_claimed_total ${m.jobsClaimedTotal}`,
      `relayq_jobs_succeeded_total ${m.jobsSucceededTotal}`,
      `relayq_jobs_retried_total ${m.jobsRetriedTotal}`,
      `relayq_jobs_dead_lettered_total ${m.jobsDeadLetteredTotal}`,
      `relayq_jobs_cancelled_total ${m.jobsCancelledTotal}`,
      `relayq_jobs_replayed_total ${m.jobsReplayedTotal}`,
      `relayq_fenced_commits_total ${m.fencedCommitsTotal}`,
      `relayq_leases_expired_total ${m.leasesExpiredTotal}`,
      `relayq_duplicate_payments_prevented_total ${m.duplicatePaymentsPreventedTotal}`,
      `relayq_redis_errors_total ${m.redisErrorsTotal}`,
      `relayq_rate_limit_bypassed_total ${m.rateLimitBypassedTotal}`,
      `relayq_jobs_eligible ${m.eligibleJobs}`,
      `relayq_jobs_running ${m.runningJobs}`,
      `relayq_jobs_dead_letter ${m.deadLetterJobs}`,
    ].join('\n') + '\n';
  }

  public getSnapshot(statusFilter?: string) {
    return {
      now: Date.now(),
      redisOnline: this.redisOnline,
      leaseDurationMs: this.config.leaseDurationMs,
      rateLimitPerMinute: this.config.rateLimitPerMinute,
      metrics: this.getMetrics(),
      workers: this.listWorkers(),
      jobs: this.listJobs(statusFilter).slice(0, 120),
      workflows: this.listWorkflows().slice(0, 30),
      payments: this.listPayments().slice(0, 60),
      logs: this.listLogs().slice(0, 100),
    };
  }
}
