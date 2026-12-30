import { useMemo, useState } from 'react';
import { Plus, Search, X, AlertCircle } from 'lucide-react';
import { submitJob } from '../api/relayqApi';
import type { JobRecord, JobStatus, JobType } from '../types/api';
import { LiveJobStatus } from './LiveStatusBadge';

interface JobsScreenProps {
  jobs: JobRecord[];
  onSelectJob: (job: JobRecord) => void;
  onRefresh: () => void;
}

const STATUS_FILTERS: Array<'ALL' | JobStatus> = [
  'ALL',
  'PENDING',
  'RUNNING',
  'RETRY_SCHEDULED',
  'BLOCKED',
  'SUCCEEDED',
  'DEAD_LETTER',
  'CANCELLED',
];

const DEFAULT_PAYLOADS: Record<JobType, string> = {
  ECHO: '{\n  "message": "hello-relayq"\n}',
  SLEEP: '{\n  "sleepMs": 3500\n}',
  FAIL_THEN_SUCCEED: '{\n  "failUntilAttempt": 2\n}',
  CHARGE_PAYMENT: '{\n  "paymentIdempotencyKey": "ord-9001",\n  "customerId": "cust-101",\n  "amountCents": 4999,\n  "currency": "USD"\n}',
  RESERVE_INVENTORY: '{\n  "sku": "SKU-PRO-1",\n  "quantity": 1\n}',
  SEND_RECEIPT: '{\n  "email": "dev@relayq.local"\n}',
};

const PAGE_SIZE = 15;

export default function JobsScreen({ jobs, onSelectJob, onRefresh }: JobsScreenProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | JobStatus>('ALL');
  const [page, setPage] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);

  const [jobType, setJobType] = useState<JobType>('ECHO');
  const [priority, setPriority] = useState(0);
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [idemKey, setIdemKey] = useState('');
  const [payloadText, setPayloadText] = useState(DEFAULT_PAYLOADS.ECHO);
  const [submitFeedback, setSubmitFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((j) => {
      if (statusFilter !== 'ALL' && j.status !== statusFilter) return false;
      if (!q) return true;
      return (
        j.id.toLowerCase().includes(q) ||
        j.type.toLowerCase().includes(q) ||
        (j.lastError ?? '').toLowerCase().includes(q) ||
        (j.leaseOwner ?? '').toLowerCase().includes(q) ||
        (j.idempotencyKey ?? '').toLowerCase().includes(q)
      );
    });
  }, [jobs, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visible = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const handleTypeChange = (next: JobType) => {
    setJobType(next);
    setPayloadText(DEFAULT_PAYLOADS[next]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitFeedback(null);
    try {
      const parsed = JSON.parse(payloadText) as Record<string, unknown>;
      const res = await submitJob({
        type: jobType,
        payload: parsed,
        priority,
        maxAttempts,
        idempotencyKey: idemKey.trim() || undefined,
      });
      setSubmitFeedback({
        kind: 'ok',
        text: res.deduplicated
          ? `200 OK — Idempotent replay returned existing job ${res.job.id}`
          : `202 Accepted — Enqueued job ${res.job.id}`,
      });
      onRefresh();
    } catch (err) {
      setSubmitFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to submit job',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-zinc-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Search ID, type, error, worker…"
              className="h-9 w-full rounded-md border border-zinc-200 bg-white pr-3 pl-8 text-xs focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900"
            />
          </div>
          <select
            aria-label="Filter jobs by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'ALL' | JobStatus);
              setPage(0);
            }}
            className="h-9 rounded-md border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
          >
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === 'ALL' ? 'All statuses' : s}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={() => {
            setSubmitFeedback(null);
            setModalOpen(true);
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700"
        >
          <Plus className="h-3.5 w-3.5" />
          Submit job
        </button>
      </div>

      <div className="overflow-x-auto rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            <tr>
              <th className="px-4 py-2.5 font-medium">Job ID</th>
              <th className="px-4 py-2.5 font-medium">Type</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 font-medium">Attempts</th>
              <th className="px-4 py-2.5 font-medium">Lease owner</th>
              <th className="px-4 py-2.5 font-medium">Fence</th>
              <th className="px-4 py-2.5 font-medium">Error</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {visible.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-zinc-500">
                  No matching jobs. Submit a job to watch workers claim and process it.
                </td>
              </tr>
            ) : (
              visible.map((job) => (
                <tr
                  key={job.id}
                  onClick={() => onSelectJob(job)}
                  className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                >
                  <td className="px-4 py-2.5 font-mono font-medium text-blue-700 dark:text-blue-400">
                    {job.id.slice(0, 12)}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{job.type}</td>
                  <td className="px-4 py-2.5">
                    <LiveJobStatus status={job.status} />
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {job.attempt}/{job.maxAttempts}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-zinc-600 dark:text-zinc-400">
                    {job.leaseOwner ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{job.fencingToken}</td>
                  <td className="max-w-xs truncate px-4 py-2.5 text-zinc-500 dark:text-zinc-400">
                    {job.lastError ?? '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
        <span>
          Showing {visible.length} of {filtered.length} jobs
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="rounded border border-zinc-200 px-2.5 py-1 disabled:opacity-40 dark:border-zinc-700"
          >
            Prev
          </button>
          <span className="font-mono">
            {safePage + 1} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage + 1 >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            className="rounded border border-zinc-200 px-2.5 py-1 disabled:opacity-40 dark:border-zinc-700"
          >
            Next
          </button>
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Submit new job">
          <div className="fixed inset-0 bg-black/50" onClick={() => setModalOpen(false)} />
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="relative z-10 w-full max-w-lg space-y-4 rounded-md border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Submit Job</h2>
              <button type="button" onClick={() => setModalOpen(false)} className="rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <X className="h-4 w-4" />
              </button>
            </div>

            {submitFeedback && (
              <div
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  submitFeedback.kind === 'ok'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                }`}
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="font-mono break-all">{submitFeedback.text}</span>
              </div>
            )}

            <div className="grid grid-cols-3 gap-3 text-xs">
              <label className="col-span-3 space-y-1">
                <span className="font-medium text-zinc-600 dark:text-zinc-400">Type</span>
                <select
                  value={jobType}
                  onChange={(e) => handleTypeChange(e.target.value as JobType)}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-950"
                >
                  {(Object.keys(DEFAULT_PAYLOADS) as JobType[]).map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-zinc-600 dark:text-zinc-400">Priority</span>
                <input
                  type="number"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-zinc-600 dark:text-zinc-400">Max attempts</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-zinc-600 dark:text-zinc-400">Idempotency key</span>
                <input
                  type="text"
                  value={idemKey}
                  onChange={(e) => setIdemKey(e.target.value)}
                  placeholder="optional"
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-zinc-600 dark:text-zinc-400">Payload (JSON)</span>
              <textarea
                rows={5}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className="w-full rounded-md border border-zinc-300 bg-zinc-50 p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-md border border-zinc-300 px-3 py-2 text-xs font-medium dark:border-zinc-700"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {submitting ? 'Submitting…' : 'Submit'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
