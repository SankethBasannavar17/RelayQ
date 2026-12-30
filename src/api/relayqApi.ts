import type {
  JobEventRecord,
  JobRecord,
  PaymentEntry,
  StateSnapshot,
  SubmitJobInput,
  SubmitWorkflowInput,
  WorkflowDetail,
} from '../types/api';

const API_BASE = (import.meta.env.VITE_RELAYQ_API_BASE as string | undefined) || '/api/v1';
const API_KEY = (import.meta.env.VITE_RELAYQ_API_KEY as string | undefined) || '';

function buildHeaders(extra?: Record<string, string>): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  if (API_KEY) {
    headers['X-API-Key'] = API_KEY;
  }
  return headers;
}

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string };
    return body.message || body.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status} ${res.statusText}`;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: buildHeaders(init?.headers as Record<string, string> | undefined),
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as T;
}

export async function fetchState(status = 'ALL'): Promise<StateSnapshot> {
  return requestJson<StateSnapshot>(`/state?status=${encodeURIComponent(status)}`);
}

export async function fetchJobEvents(jobId: string): Promise<JobEventRecord[]> {
  return requestJson<JobEventRecord[]>(`/jobs/${encodeURIComponent(jobId)}/events`);
}

export async function submitJob(
  input: SubmitJobInput
): Promise<{ job: JobRecord; deduplicated: boolean; status: number }> {
  const headers: Record<string, string> = {};
  if (input.idempotencyKey && input.idempotencyKey.trim()) {
    headers['Idempotency-Key'] = input.idempotencyKey.trim();
  }
  const res = await fetch(`${API_BASE}/jobs`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(headers),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  const job = (await res.json()) as JobRecord;
  return {
    job,
    deduplicated: res.headers.get('X-Idempotent-Replay') === 'true',
    status: res.status,
  };
}

export async function cancelJob(jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(`/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
}

export async function replayDeadLetter(jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(`/dlq/${encodeURIComponent(jobId)}/replay`, { method: 'POST' });
}

export async function submitWorkflow(
  input: SubmitWorkflowInput
): Promise<{ workflow: WorkflowDetail['workflow']; steps: JobRecord[]; deduplicated: boolean }> {
  const headers: Record<string, string> = {};
  if (input.idempotencyKey && input.idempotencyKey.trim()) {
    headers['Idempotency-Key'] = input.idempotencyKey.trim();
  }
  return requestJson(`/workflows`, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
}

export async function cancelWorkflow(workflowId: string): Promise<WorkflowDetail> {
  return requestJson<WorkflowDetail>(`/workflows/${encodeURIComponent(workflowId)}/cancel`, {
    method: 'POST',
  });
}

export async function controlWorker(
  workerId: string,
  action: 'kill' | 'freeze' | 'drain' | 'start',
  freezeMs = 9500
): Promise<unknown> {
  return requestJson(`/workers/${encodeURIComponent(workerId)}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ freezeMs }),
  });
}

export async function toggleRedis(online: boolean): Promise<{ redisOnline: boolean }> {
  return requestJson<{ redisOnline: boolean }>(`/redis/toggle`, {
    method: 'POST',
    body: JSON.stringify({ online }),
  });
}

export async function chargeFakePayment(input: {
  idempotencyKey: string;
  customerId: string;
  amountCents: number;
  currency?: string;
}): Promise<{ payment: PaymentEntry; deduplicated: boolean }> {
  return requestJson(`/fake-payments/charge`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
