import { useEffect, useState } from 'react';
import { X, RotateCcw, Ban, AlertCircle } from 'lucide-react';
import { cancelJob, fetchJobEvents, replayDeadLetter } from '../api/relayqApi';
import type { JobEventRecord, JobRecord } from '../types/api';
import { LiveJobStatus } from './LiveStatusBadge';

interface JobDetailDrawerProps {
  job: JobRecord | null;
  onClose: () => void;
  onActionDone: () => void;
}

function fmtTime(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}

export default function JobDetailDrawer({ job, onClose, onActionDone }: JobDetailDrawerProps) {
  const [events, setEvents] = useState<JobEventRecord[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && job) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [job, onClose]);

  useEffect(() => {
    if (!job) {
      setEvents([]);
      return;
    }
    let active = true;
    setLoadingEvents(true);
    setActionError(null);
    fetchJobEvents(job.id)
      .then((res) => {
        if (active) setEvents(res);
      })
      .catch((err) => {
        if (active) setActionError(err instanceof Error ? err.message : 'Failed to load events');
      })
      .finally(() => {
        if (active) setLoadingEvents(false);
      });
    return () => {
      active = false;
    };
  }, [job?.id, job?.updatedAt]);

  if (!job) return null;

  const canCancel = !['SUCCEEDED', 'DEAD_LETTER', 'CANCELLED'].includes(job.status);
  const canReplay = job.status === 'DEAD_LETTER';

  const handleCancel = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await cancelJob(job.id);
      onActionDone();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to cancel job');
    } finally {
      setBusy(false);
    }
  };

  const handleReplay = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await replayDeadLetter(job.id);
      onActionDone();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to replay dead-letter job');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Job details for ${job.id}`}
    >
      <div className="fixed inset-0 bg-black/50" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {job.id}
              </h2>
              <LiveJobStatus status={job.status} />
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {job.type}
              {job.stepKey ? ` · step:${job.stepKey}` : ''}
              {job.workflowId ? ` · wf:${job.workflowId.slice(0, 8)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close job detail drawer"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {actionError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {job.lastError && (
            <div className="rounded-md border border-rose-300 bg-rose-50/70 p-3 dark:border-rose-900 dark:bg-rose-950/30">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                Last Error
              </p>
              <p className="mt-1 font-mono text-xs break-words text-rose-900 dark:text-rose-200">
                {job.lastError}
              </p>
            </div>
          )}

          <dl className="grid grid-cols-2 gap-3 rounded-md border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950/50">
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Attempts</dt>
              <dd className="mt-0.5 font-mono font-medium">
                {job.attempt} / {job.maxAttempts}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Fencing token</dt>
              <dd className="mt-0.5 font-mono font-medium">{job.fencingToken}</dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Lease owner</dt>
              <dd className="mt-0.5 font-mono">{job.leaseOwner ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Lease expires</dt>
              <dd className="mt-0.5 font-mono">{fmtTime(job.leaseExpiresAt)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Created</dt>
              <dd className="mt-0.5 font-mono">{fmtTime(job.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500 dark:text-zinc-400">Completed</dt>
              <dd className="mt-0.5 font-mono">{fmtTime(job.completedAt)}</dd>
            </div>
            {job.idempotencyKey && (
              <div className="col-span-2">
                <dt className="text-zinc-500 dark:text-zinc-400">Idempotency key</dt>
                <dd className="mt-0.5 font-mono break-all">{job.idempotencyKey}</dd>
              </div>
            )}
          </dl>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              State Timeline
            </h3>
            {loadingEvents && events.length === 0 ? (
              <p className="text-xs text-zinc-500">Loading events…</p>
            ) : events.length === 0 ? (
              <p className="text-xs text-zinc-500">No events recorded yet.</p>
            ) : (
              <ol className="space-y-2 border-l border-zinc-200 pl-4 dark:border-zinc-700">
                {events.map((ev) => (
                  <li key={ev.id} className="relative text-xs">
                    <span
                      className="absolute top-1.5 -left-[21px] h-2 w-2 rounded-full bg-blue-600"
                      aria-hidden="true"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                        {ev.eventType}
                        {ev.toStatus ? ` → ${ev.toStatus}` : ''}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {fmtTime(ev.createdAt)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
                      {ev.detail}
                      {ev.workerId ? ` · ${ev.workerId}` : ''}
                      {ev.fencingToken != null ? ` · token=${ev.fencingToken}` : ''}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Payload
            </h3>
            <pre className="overflow-x-auto rounded-md border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
              {JSON.stringify(job.payload, null, 2)}
            </pre>
          </section>

          {job.result && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Result
              </h3>
              <pre className="overflow-x-auto rounded-md border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                {JSON.stringify(job.result, null, 2)}
              </pre>
            </section>
          )}
        </div>

        {(canCancel || canReplay) && (
          <div className="flex items-center justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
            {canCancel && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCancel()}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                <Ban className="h-3.5 w-3.5" />
                Cancel job
              </button>
            )}
            {canReplay && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReplay()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Replay from DLQ
              </button>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
