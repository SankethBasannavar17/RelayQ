import { useState } from 'react';
import { RotateCcw, AlertOctagon, X } from 'lucide-react';
import { replayDeadLetter, submitJob } from '../api/relayqApi';
import type { JobRecord } from '../types/api';
import { LiveJobStatus } from './LiveStatusBadge';

interface DeadLettersScreenProps {
  jobs: JobRecord[];
  onSelectJob: (job: JobRecord) => void;
  onRefresh: () => void;
}

export default function DeadLettersScreen({ jobs, onSelectJob, onRefresh }: DeadLettersScreenProps) {
  const deadJobs = jobs.filter((j) => j.status === 'DEAD_LETTER');
  const [confirmJob, setConfirmJob] = useState<JobRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirmReplay = async () => {
    if (!confirmJob) return;
    setBusy(true);
    setError(null);
    try {
      await replayDeadLetter(confirmJob.id);
      setConfirmJob(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replay failed');
    } finally {
      setBusy(false);
    }
  };

  const spawnPoisonJob = async () => {
    setBusy(true);
    setError(null);
    try {
      await submitJob({
        type: 'FAIL_THEN_SUCCEED',
        payload: { failUntilAttempt: 99 },
        maxAttempts: 2,
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enqueue test job');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Dead-Letter Queue</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Jobs that exhausted max attempts. Inspect root cause before replaying back to PENDING.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void spawnPoisonJob()}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
        >
          Enqueue failing test job
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {deadJobs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-zinc-200 bg-white p-12 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
          <AlertOctagon className="h-5 w-5 text-zinc-400" />
          <p>Dead-letter queue is empty.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Job ID</th>
                <th className="px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Attempts</th>
                <th className="px-4 py-2.5 font-medium">Last Error</th>
                <th className="px-4 py-2.5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {deadJobs.map((job) => (
                <tr key={job.id}>
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectJob(job)}
                      className="font-mono font-medium text-blue-700 hover:underline dark:text-blue-400"
                    >
                      {job.id.slice(0, 12)}
                    </button>
                  </td>
                  <td className="px-4 py-2.5 font-mono">{job.type}</td>
                  <td className="px-4 py-2.5">
                    <LiveJobStatus status={job.status} />
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {job.attempt}/{job.maxAttempts}
                  </td>
                  <td className="max-w-md truncate px-4 py-2.5 text-zinc-600 dark:text-zinc-400">
                    {job.lastError ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => setConfirmJob(job)}
                      className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Replay
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirmJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Confirm DLQ replay">
          <div className="fixed inset-0 bg-black/50" onClick={() => setConfirmJob(null)} />
          <div className="relative z-10 w-full max-w-md space-y-4 rounded-md border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Confirm DLQ Replay</h3>
              <button type="button" onClick={() => setConfirmJob(null)} className="rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              Replay job <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">{confirmJob.id}</span>{' '}
              back to <span className="font-mono">PENDING</span>? Its attempt counter resets to 0 and its{' '}
              <span className="font-mono">fencing_token</span> increments. Ensure external side effects remain idempotent.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmJob(null)}
                className="rounded-md border border-zinc-300 px-3 py-2 text-xs font-medium dark:border-zinc-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmReplay()}
                className="rounded-md bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? 'Replaying…' : 'Confirm replay'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
