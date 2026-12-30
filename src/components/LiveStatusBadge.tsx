import type { JobStatus, WorkerState, WorkflowStatus } from '../types/api';

const JOB_META: Record<JobStatus, { label: string; dot: string; text: string }> = {
  BLOCKED: { label: 'Blocked', dot: 'bg-zinc-400', text: 'text-zinc-600 dark:text-zinc-400' },
  PENDING: { label: 'Pending', dot: 'bg-sky-500', text: 'text-sky-700 dark:text-sky-400' },
  RUNNING: { label: 'Running', dot: 'bg-blue-600 animate-pulse', text: 'text-blue-700 dark:text-blue-400' },
  RETRY_SCHEDULED: { label: 'Retry', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  SUCCEEDED: { label: 'Succeeded', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  DEAD_LETTER: { label: 'Dead letter', dot: 'bg-rose-600', text: 'text-rose-700 dark:text-rose-400' },
  CANCELLED: { label: 'Cancelled', dot: 'bg-zinc-500', text: 'text-zinc-500 dark:text-zinc-400' },
};

const WF_META: Record<WorkflowStatus, { label: string; dot: string; text: string }> = {
  PENDING: { label: 'Pending', dot: 'bg-sky-500', text: 'text-sky-700 dark:text-sky-400' },
  RUNNING: { label: 'Running', dot: 'bg-blue-600 animate-pulse', text: 'text-blue-700 dark:text-blue-400' },
  SUCCEEDED: { label: 'Succeeded', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  FAILED: { label: 'Failed', dot: 'bg-rose-600', text: 'text-rose-700 dark:text-rose-400' },
  CANCELLED: { label: 'Cancelled', dot: 'bg-zinc-500', text: 'text-zinc-500 dark:text-zinc-400' },
};

const WORKER_META: Record<WorkerState, { label: string; dot: string; text: string }> = {
  ONLINE: { label: 'Online', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  FROZEN: { label: 'Frozen', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  DRAINING: { label: 'Draining', dot: 'bg-blue-500', text: 'text-blue-700 dark:text-blue-400' },
  KILLED: { label: 'Killed', dot: 'bg-rose-600', text: 'text-rose-700 dark:text-rose-400' },
  STOPPED: { label: 'Stopped', dot: 'bg-zinc-500', text: 'text-zinc-500 dark:text-zinc-400' },
};

export function LiveJobStatus({ status }: { status: JobStatus }) {
  const m = JOB_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${m.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} aria-hidden="true" />
      {m.label}
    </span>
  );
}

export function LiveWorkflowStatus({ status }: { status: WorkflowStatus }) {
  const m = WF_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${m.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} aria-hidden="true" />
      {m.label}
    </span>
  );
}

export function LiveWorkerState({ state }: { state: WorkerState }) {
  const m = WORKER_META[state];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${m.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} aria-hidden="true" />
      {m.label}
    </span>
  );
}
