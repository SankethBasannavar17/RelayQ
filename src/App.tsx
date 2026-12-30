import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { fetchState } from './api/relayqApi';
import type { JobRecord, StateSnapshot } from './types/api';
import { useTheme } from './lib/theme';
import AppShell, { type NavScreen } from './components/AppShell';
import OverviewScreen, { type TelemetryPoint } from './components/OverviewScreen';
import JobsScreen from './components/JobsScreen';
import WorkflowsScreen from './components/WorkflowsScreen';
import WorkersScreen from './components/WorkersScreen';
import DeadLettersScreen from './components/DeadLettersScreen';
import JobDetailDrawer from './components/JobDetailDrawer';

const MAX_HISTORY_POINTS = 20;

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [activeScreen, setActiveScreen] = useState<NavScreen>('overview');
  const [snapshot, setSnapshot] = useState<StateSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [history, setHistory] = useState<TelemetryPoint[]>([]);

  const prevTotals = useRef<{ succeeded: number; retriedOrDlq: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await fetchState('ALL');
      setSnapshot(next);
      setError(null);

      const curSucceeded = next.metrics.jobsSucceededTotal;
      const curRetriedOrDlq = next.metrics.jobsRetriedTotal + next.metrics.jobsDeadLetteredTotal;
      const deltaSucceeded = prevTotals.current ? Math.max(0, curSucceeded - prevTotals.current.succeeded) : 0;
      const deltaRetried = prevTotals.current ? Math.max(0, curRetriedOrDlq - prevTotals.current.retriedOrDlq) : 0;
      prevTotals.current = { succeeded: curSucceeded, retriedOrDlq: curRetriedOrDlq };

      const timeLabel = new Date(next.now).toLocaleTimeString([], {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      setHistory((prev) => [
        ...prev.slice(-(MAX_HISTORY_POINTS - 1)),
        {
          time: timeLabel,
          succeeded: deltaSucceeded,
          retriedOrDlq: deltaRetried,
          e2eP95Ms: next.metrics.e2eP95Ms ?? 0,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach RelayQ API');
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [load]);

  const selectedJob: JobRecord | null =
    selectedJobId && snapshot
      ? snapshot.jobs.find((j) => j.id === selectedJobId) ??
        snapshot.workflows.flatMap((w) => w.steps).find((s) => s.id === selectedJobId) ??
        null
      : null;

  return (
    <AppShell
      activeScreen={activeScreen}
      onSelectScreen={setActiveScreen}
      theme={theme}
      onToggleTheme={toggleTheme}
      dlqCount={snapshot?.metrics.deadLetterJobs ?? 0}
    >
      {error && !snapshot ? (
        <div className="mx-auto max-w-lg p-6">
          <div role="alert" className="space-y-3 rounded-md border border-rose-300 bg-white p-5 dark:border-rose-900 dark:bg-zinc-900">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div className="space-y-1 text-xs">
                <h2 className="font-semibold text-zinc-900 dark:text-zinc-100">API connection error</h2>
                <p className="text-zinc-600 dark:text-zinc-400">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              Retry
            </button>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="p-6 text-xs text-zinc-500">Connecting to RelayQ API…</div>
      ) : (
        <>
          {activeScreen === 'overview' && (
            <OverviewScreen
              theme={theme}
              snapshot={snapshot}
              history={history}
              onRefresh={() => void load()}
              onSelectJob={(job) => setSelectedJobId(job.id)}
              onNavigate={setActiveScreen}
            />
          )}
          {activeScreen === 'jobs' && (
            <JobsScreen
              jobs={snapshot.jobs}
              onSelectJob={(job) => setSelectedJobId(job.id)}
              onRefresh={() => void load()}
            />
          )}
          {activeScreen === 'workflows' && (
            <WorkflowsScreen
              workflows={snapshot.workflows}
              onSelectJob={(job) => setSelectedJobId(job.id)}
              onRefresh={() => void load()}
            />
          )}
          {activeScreen === 'workers' && (
            <WorkersScreen
              now={snapshot.now}
              redisOnline={snapshot.redisOnline}
              workers={snapshot.workers}
              payments={snapshot.payments}
              onRefresh={() => void load()}
            />
          )}
          {activeScreen === 'dead_letters' && (
            <DeadLettersScreen
              jobs={snapshot.jobs}
              onSelectJob={(job) => setSelectedJobId(job.id)}
              onRefresh={() => void load()}
            />
          )}
        </>
      )}

      <JobDetailDrawer
        job={selectedJob}
        onClose={() => setSelectedJobId(null)}
        onActionDone={() => void load()}
      />
    </AppShell>
  );
}
