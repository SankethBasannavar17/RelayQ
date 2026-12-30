import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { RefreshCw, Play, AlertCircle } from 'lucide-react';
import { submitJob } from '../api/relayqApi';
import type { JobRecord, StateSnapshot } from '../types/api';
import type { Theme } from '../lib/theme';
import { LiveJobStatus, LiveWorkerState } from './LiveStatusBadge';

export interface TelemetryPoint {
  time: string;
  succeeded: number;
  retriedOrDlq: number;
  e2eP95Ms: number;
}

interface OverviewScreenProps {
  theme: Theme;
  snapshot: StateSnapshot;
  history: TelemetryPoint[];
  onRefresh: () => void;
  onSelectJob: (job: JobRecord) => void;
  onNavigate: (screen: 'jobs' | 'workflows' | 'workers' | 'dead_letters') => void;
}

export default function OverviewScreen({
  theme,
  snapshot,
  history,
  onRefresh,
  onSelectJob,
  onNavigate,
}: OverviewScreenProps) {
  const isDark = theme === 'dark';
  const gridStroke = isDark ? '#27272a' : '#e4e4e7';
  const tickColor = isDark ? '#a1a1aa' : '#52525b';
  const accentColor = isDark ? '#60a5fa' : '#2563eb';
  const tooltipBg = isDark ? '#18181b' : '#ffffff';
  const tooltipBorder = isDark ? '#3f3f46' : '#d4d4d8';
  const tooltipText = isDark ? '#f4f4f5' : '#18181b';

  const m = snapshot.metrics;
  const recentFailures = snapshot.jobs
    .filter((j) => j.status === 'DEAD_LETTER' || j.status === 'RETRY_SCHEDULED' || Boolean(j.lastError))
    .slice(0, 6);

  const handleSeedQuickBatch = async () => {
    const batch = [
      submitJob({ type: 'ECHO', payload: { demo: 'fast-echo-1' } }),
      submitJob({ type: 'ECHO', payload: { demo: 'fast-echo-2' } }),
      submitJob({
        type: 'CHARGE_PAYMENT',
        payload: { paymentIdempotencyKey: `ord-${Date.now()}`, customerId: 'cust-101', amountCents: 4999, currency: 'USD' },
      }),
      submitJob({
        type: 'FAIL_THEN_SUCCEED',
        payload: { failUntilAttempt: 1 },
        maxAttempts: 3,
      }),
    ];
    await Promise.allSettled(batch);
    onRefresh();
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Cluster telemetry
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Redis signalling:{' '}
            <span className={snapshot.redisOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
              {snapshot.redisOnline ? 'online' : 'offline (fail-open polling)'}
            </span>
            {' · '}Lease: <span className="font-mono">{snapshot.leaseDurationMs}ms</span>
            {' · '}Fenced commits: <span className="font-mono">{m.fencedCommitsTotal}</span>
            {' · '}Dup payments prevented: <span className="font-mono">{m.duplicatePaymentsPreventedTotal}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSeedQuickBatch()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Run sample batch
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => onNavigate('jobs')}
          className="rounded-md border border-zinc-200 bg-white p-4 text-left hover:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-500"
        >
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Eligible queue</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{m.eligibleJobs}</p>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('jobs')}
          className="rounded-md border border-zinc-200 bg-white p-4 text-left hover:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-500"
        >
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Running</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-blue-700 tabular-nums dark:text-blue-400">
            {m.runningJobs}
          </p>
        </button>
        <div className="rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Succeeded</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
            {m.jobsSucceededTotal}
          </p>
        </div>
        <div className="rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Retried</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums dark:text-amber-400">
            {m.jobsRetriedTotal}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('dead_letters')}
          className="rounded-md border border-zinc-200 bg-white p-4 text-left hover:border-rose-500 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-rose-500"
        >
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Dead letters</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-rose-700 tabular-nums dark:text-rose-400">
            {m.deadLetterJobs}
          </p>
        </button>
      </div>

      {/* Live Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Completed / Retried (Live Deltas)
            </h3>
            <span className="font-mono text-xs text-zinc-600 dark:text-zinc-300">
              {m.effectiveJobsPerSec != null ? `${m.effectiveJobsPerSec} jobs/s` : 'no ECHO baseline yet'}
            </span>
          </div>
          <div className="h-56 w-full">
            {history.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                Waiting for telemetry samples…
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={history} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <XAxis dataKey="time" tick={{ fill: tickColor, fontSize: 11 }} />
                  <YAxis tick={{ fill: tickColor, fontSize: 11 }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ backgroundColor: tooltipBg, borderColor: tooltipBorder, color: tooltipText, fontSize: 12 }}
                  />
                  <Bar dataKey="succeeded" name="Succeeded" fill={accentColor} radius={[2, 2, 0, 0]} />
                  <Bar dataKey="retriedOrDlq" name="Retried / DLQ" fill="#f59e0b" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              ECHO End-to-End p95 Latency (ms)
            </h3>
            <span className="font-mono text-xs text-zinc-600 dark:text-zinc-300">
              {m.e2eP95Ms != null ? `${m.e2eP95Ms} ms (n=${m.sampleEchoCount})` : '—'}
            </span>
          </div>
          <div className="h-56 w-full">
            {history.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                Submit ECHO jobs to plot real p95 latency.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <XAxis dataKey="time" tick={{ fill: tickColor, fontSize: 11 }} />
                  <YAxis tick={{ fill: tickColor, fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{ backgroundColor: tooltipBg, borderColor: tooltipBorder, color: tooltipText, fontSize: 12 }}
                  />
                  <Line type="monotone" dataKey="e2eP95Ms" name="p95 ms" stroke={accentColor} strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>
      </div>

      {/* Bottom split: Worker Health + Recent Failures */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Workers
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('workers')}
              className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Manage & fault inject
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <tr>
                  <th className="px-4 py-2 font-medium">Worker</th>
                  <th className="px-4 py-2 font-medium">State</th>
                  <th className="px-4 py-2 font-medium">Active</th>
                  <th className="px-4 py-2 font-medium">Completed</th>
                  <th className="px-4 py-2 font-medium">Fenced</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {snapshot.workers.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2.5 font-mono font-medium">{w.id}</td>
                    <td className="px-4 py-2.5">
                      <LiveWorkerState state={w.state} />
                    </td>
                    <td className="px-4 py-2.5 font-mono">
                      {w.activeJobIds.length}/{w.concurrency}
                    </td>
                    <td className="px-4 py-2.5 font-mono">{w.completedCount}</td>
                    <td className="px-4 py-2.5 font-mono">{w.fencedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Recent Failures & Retries
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('dead_letters')}
              className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Dead letters
            </button>
          </div>
          {recentFailures.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 px-4 py-10 text-xs text-zinc-500">
              <AlertCircle className="h-4 w-4 text-zinc-400" aria-hidden="true" />
              No failed or retried jobs yet.
            </div>
          ) : (
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {recentFailures.map((job) => (
                <li key={job.id}>
                  <button
                    type="button"
                    onClick={() => onSelectJob(job)}
                    className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-medium">{job.id.slice(0, 12)}</span>
                        <span className="text-[11px] text-zinc-500">{job.type}</span>
                      </div>
                      <p className="truncate text-xs text-zinc-600 dark:text-zinc-400">
                        {job.lastError || 'Retry scheduled'}
                      </p>
                    </div>
                    <LiveJobStatus status={job.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
