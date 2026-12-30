import { useState } from 'react';
import { Plus, Ban, ArrowRight } from 'lucide-react';
import { cancelWorkflow, submitWorkflow } from '../api/relayqApi';
import type { JobRecord, WorkflowDetail } from '../types/api';
import { LiveJobStatus, LiveWorkflowStatus } from './LiveStatusBadge';

interface WorkflowsScreenProps {
  workflows: WorkflowDetail[];
  onSelectJob: (job: JobRecord) => void;
  onRefresh: () => void;
}

export default function WorkflowsScreen({ workflows, onSelectJob, onRefresh }: WorkflowsScreenProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const launchCheckoutDag = async () => {
    setBusy(true);
    setError(null);
    const key = `ord-${Date.now()}`;
    try {
      await submitWorkflow({
        name: `checkout-${key.slice(-5)}`,
        idempotencyKey: `wf-${key}`,
        steps: [
          {
            key: 'charge',
            type: 'CHARGE_PAYMENT',
            payload: { paymentIdempotencyKey: `pay-${key}`, customerId: 'cust-demo', amountCents: 7499, currency: 'USD' },
            dependsOn: [],
          },
          {
            key: 'reserve',
            type: 'RESERVE_INVENTORY',
            payload: { sku: 'SKU-LAPTOP-14', quantity: 1 },
            dependsOn: ['charge'],
          },
          {
            key: 'receipt',
            type: 'SEND_RECEIPT',
            payload: { email: 'buyer@relayq.local' },
            dependsOn: ['reserve'],
          },
        ],
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit workflow');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await cancelWorkflow(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel workflow');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Multi-step DAG Workflows</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Validated with Kahn&apos;s algorithm; downstream steps unlock transactionally after upstream parents succeed.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void launchCheckoutDag()}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Launch checkout DAG
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {workflows.length === 0 ? (
        <div className="rounded-md border border-zinc-200 bg-white p-10 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
          No workflows yet. Launch a 3-step checkout DAG (charge → reserve → receipt) to inspect live unlocking.
        </div>
      ) : (
        <div className="space-y-4">
          {workflows.map(({ workflow, steps, dependencies }) => {
            const depsByJob = new Map<string, string[]>();
            for (const d of dependencies) {
              const arr = depsByJob.get(d.jobId) ?? [];
              const parentKey = steps.find((s) => s.id === d.dependsOnJobId)?.stepKey ?? d.dependsOnJobId.slice(0, 6);
              arr.push(parentKey);
              depsByJob.set(d.jobId, arr);
            }
            const active = workflow.status === 'PENDING' || workflow.status === 'RUNNING';
            return (
              <section
                key={workflow.id}
                className="space-y-3 rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <h3 className="font-mono text-xs font-semibold">{workflow.name}</h3>
                      <LiveWorkflowStatus status={workflow.status} />
                    </div>
                    <p className="font-mono text-[11px] text-zinc-500">
                      {workflow.id} · {workflow.completedSteps}/{workflow.totalSteps} completed
                      {workflow.failedSteps > 0 ? ` · ${workflow.failedSteps} failed` : ''}
                    </p>
                  </div>
                  {active && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancel(workflow.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Ban className="h-3 w-3" />
                      Cancel
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {steps.map((step, idx) => {
                    const parents = depsByJob.get(step.id) ?? [];
                    return (
                      <div key={step.id} className="flex items-center gap-2">
                        {idx > 0 && <ArrowRight className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />}
                        <button
                          type="button"
                          onClick={() => onSelectJob(step)}
                          className="min-w-[155px] rounded-md border border-zinc-200 bg-zinc-50 p-2.5 text-left hover:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold">{step.stepKey ?? step.id.slice(0, 6)}</span>
                            <LiveJobStatus status={step.status} />
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-zinc-500">{step.type}</p>
                          <p className="mt-0.5 text-[10px] text-zinc-400">
                            {parents.length > 0 ? `after: ${parents.join(', ')}` : 'root step'}
                          </p>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
