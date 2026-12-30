import { useState } from 'react';
import { Skull, Snowflake, Play, Power, Wifi, WifiOff, CreditCard } from 'lucide-react';
import { chargeFakePayment, controlWorker, toggleRedis } from '../api/relayqApi';
import type { PaymentEntry, WorkerRuntimeInfo } from '../types/api';
import { LiveWorkerState } from './LiveStatusBadge';

interface WorkersScreenProps {
  now: number;
  redisOnline: boolean;
  workers: WorkerRuntimeInfo[];
  payments: PaymentEntry[];
  onRefresh: () => void;
}

export default function WorkersScreen({ now, redisOnline, workers, payments, onRefresh }: WorkersScreenProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const act = async (workerId: string, action: 'kill' | 'freeze' | 'drain' | 'start') => {
    setBusyKey(`${workerId}:${action}`);
    setMessage(null);
    try {
      await controlWorker(workerId, action);
      setMessage(`${workerId}: ${action.toUpperCase()} sent.`);
      onRefresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRedisToggle = async () => {
    setBusyKey('redis');
    try {
      await toggleRedis(!redisOnline);
      onRefresh();
    } finally {
      setBusyKey(null);
    }
  };

  const testDuplicateCharge = async () => {
    setBusyKey('payment');
    setMessage(null);
    try {
      const key = 'demo-double-charge-key';
      const first = await chargeFakePayment({ idempotencyKey: key, customerId: 'cust-verify', amountCents: 1999, currency: 'USD' });
      const second = await chargeFakePayment({ idempotencyKey: key, customerId: 'cust-verify', amountCents: 1999, currency: 'USD' });
      setMessage(
        `Sent 2 identical charges (key=${key}): first.deduplicated=${first.deduplicated}, second.deduplicated=${second.deduplicated}.`
      );
      onRefresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Charge test failed');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Workers & Fault Injection</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Freeze a worker past the lease window to observe reaper recovery and fencing token rejection.
          </p>
        </div>
        <button
          type="button"
          disabled={busyKey === 'redis'}
          onClick={() => void handleRedisToggle()}
          className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium ${
            redisOnline
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
          }`}
        >
          {redisOnline ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
          Redis: {redisOnline ? 'Online (click to simulate outage)' : 'Down — fail-open active'}
        </button>
      </div>

      {message && (
        <div className="rounded-md border border-zinc-200 bg-zinc-100 px-3 py-2 font-mono text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
          {message}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {workers.map((w) => {
          const hbAgoSec = w.lastHeartbeatAt ? Math.max(0, Math.round((now - w.lastHeartbeatAt) / 1000)) : null;
          const stale = hbAgoSec != null && hbAgoSec > 5 && w.state === 'ONLINE';
          return (
            <section
              key={w.id}
              className="space-y-4 rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <h3 className="font-mono text-sm font-semibold">{w.id}</h3>
                  <p className="text-xs text-zinc-500">
                    Heartbeat: {hbAgoSec != null ? `${hbAgoSec}s ago` : '—'}
                    {stale ? ' (stale warning)' : ''}
                  </p>
                </div>
                <LiveWorkerState state={w.state} />
              </div>

              <dl className="grid grid-cols-4 gap-2 rounded-md border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
                <div>
                  <dt className="text-zinc-500">Active</dt>
                  <dd className="font-mono font-semibold">
                    {w.activeJobIds.length}/{w.concurrency}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Claimed</dt>
                  <dd className="font-mono font-semibold">{w.claimedCount}</dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Done</dt>
                  <dd className="font-mono font-semibold">{w.completedCount}</dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Fenced</dt>
                  <dd className="font-mono font-semibold text-amber-700 dark:text-amber-400">{w.fencedCount}</dd>
                </div>
              </dl>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void act(w.id, 'start')}
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  <Play className="h-3 w-3" /> Start
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void act(w.id, 'freeze')}
                  className="inline-flex items-center gap-1 rounded border border-amber-300 px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50 dark:border-amber-900 dark:text-amber-400 dark:hover:bg-amber-950/40"
                >
                  <Snowflake className="h-3 w-3" /> Freeze 9.5s
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void act(w.id, 'drain')}
                  className="inline-flex items-center gap-1 rounded border border-blue-300 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-900 dark:text-blue-400 dark:hover:bg-blue-950/40"
                >
                  <Power className="h-3 w-3" /> Drain
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void act(w.id, 'kill')}
                  className="inline-flex items-center gap-1 rounded border border-rose-300 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <Skull className="h-3 w-3" /> Kill
                </button>
              </div>
            </section>
          );
        })}
      </div>

      {/* Payment Ledger Idempotency Demo */}
      <section className="rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Idempotent Payment Ledger
            </h3>
            <p className="text-[11px] text-zinc-500">
              Backed by UNIQUE (idempotency_key) in PostgreSQL (`payment_ledger` table).
            </p>
          </div>
          <button
            type="button"
            disabled={busyKey === 'payment'}
            onClick={() => void testDuplicateCharge()}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <CreditCard className="h-3.5 w-3.5" />
            Test duplicate charge
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-2 font-medium">Idempotency Key</th>
                <th className="px-4 py-2 font-medium">Customer</th>
                <th className="px-4 py-2 font-medium">Amount</th>
                <th className="px-4 py-2 font-medium">Fence</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {payments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-zinc-500">
                    No charges recorded yet.
                  </td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2 font-mono">{p.idempotencyKey}</td>
                    <td className="px-4 py-2 font-mono">{p.customerId}</td>
                    <td className="px-4 py-2 font-mono">
                      ${(p.amountCents / 100).toFixed(2)} {p.currency}
                    </td>
                    <td className="px-4 py-2 font-mono">{p.fencingToken ?? '—'}</td>
                    <td className="px-4 py-2 font-medium text-emerald-700 dark:text-emerald-400">{p.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
