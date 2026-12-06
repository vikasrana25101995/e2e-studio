import { useEffect, useState } from 'react';
import { describeStep } from '@e2e-studio/steps';
import { listRuns, listRunSteps, screenshotUrl, watchRuns, watchRunSteps, type RunRow, type RunStepRow, type TestRow } from './data.ts';
import type { LiveRun } from './runFlow.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { db } from './supabase.ts';

const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type ShownStep = RunStepRow & { uploadFailed?: boolean };

export function RunsPanel({ test, live }: { test: TestRow; live: LiveRun | null }) {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [openSteps, setOpenSteps] = useState<RunStepRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [runsTick, setRunsTick] = useState(0);
  const [stepsTick, setStepsTick] = useState(0);
  const finishedRun = live && live.status !== 'running' ? live.runId : null;

  useEffect(() => {
    let cancelled = false;
    listRuns(db, test.id)
      .then((r) => !cancelled && setRuns(r))
      .catch((e) => !cancelled && setError(messageOf(e)));
    return () => {
      cancelled = true;
    };
  }, [test.id, finishedRun, runsTick]);

  useEffect(() => {
    const bump = () => setRunsTick((t) => t + 1);
    return watchRuns(db, test.id, bump, bump);
  }, [test.id]);

  useEffect(() => {
    if (!openRun) return;
    const bump = () => setStepsTick((t) => t + 1);
    return watchRunSteps(db, openRun, bump, bump);
  }, [openRun]);

  useEffect(() => setOpenSteps([]), [openRun]);

  useEffect(() => {
    if (!openRun) return;
    let cancelled = false;
    listRunSteps(db, openRun)
      .then((s) => !cancelled && setOpenSteps(s))
      .catch((e) => !cancelled && setError(messageOf(e)));
    return () => {
      cancelled = true;
    };
  }, [openRun, stepsTick]);

  return (
    <section className="panel" aria-label={`Runs for ${test.title}`}>
      <h2>Runs · {test.title}</h2>
      {error && <p role="alert" className="error">{error}</p>}
      {live && (
        <>
          <p role="status" className={`badge ${live.status}`} style={{ justifySelf: 'start' }}>
            {live.status === 'running' ? 'Running…' : `Run ${live.status}`}
            {live.error ? `: ${live.error}` : ''}
          </p>
          <DownloadBrowser error={live.error} />
          <StepList
            test={test}
            steps={live.steps.map((s) => ({ index: s.index, status: s.status, error: s.error ?? null, screenshot_path: s.screenshotPath ?? null, uploadFailed: s.uploadFailed }))}
          />
        </>
      )}
      <h3>History</h3>
      {runs.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <ul className="history">
          {runs.map((r) => (
            <li key={r.id}>
              <button className={r.id === openRun ? 'active' : ''} onClick={() => setOpenRun(r.id)}>
                <span className={`mark ${r.status}`} aria-hidden="true">{r.status === 'passed' ? '✓' : r.status === 'failed' ? '✗' : '…'}</span>
                {new Date(r.started_at).toLocaleString()}
                {r.duration_ms != null ? ` (${r.duration_ms} ms)` : ''} — {r.status}
              </button>
            </li>
          ))}
        </ul>
      )}
      {openRun && <StepList test={test} steps={openSteps} />}
    </section>
  );
}

// ponytail: history labels steps with the test's current steps; store step text on run_steps if edits make this misleading.
function StepList({ test, steps }: { test: TestRow; steps: ShownStep[] }) {
  return (
    <ol className="steps">
      {steps.map((s) => (
        <li key={s.index} className={s.status}>
          <span className={`mark ${s.status}`} aria-label={s.status}>{MARK[s.status]}</span>
          <span>{test.steps[s.index] ? describeStep(test.steps[s.index]) : `Step ${s.index + 1}`}</span>
          {s.error && <p className="error">{s.error}</p>}
          {s.screenshot_path && <Screenshot path={s.screenshot_path} index={s.index} />}
          {s.uploadFailed && <p className="muted">Screenshot upload pending (kept on this computer)</p>}
        </li>
      ))}
    </ol>
  );
}

function Screenshot({ path, index }: { path: string; index: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    screenshotUrl(db, path)
      .then((u) => !cancelled && setUrl(u))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path]);
  return url ? <img className="shot" src={url} alt={`Failure screenshot for step ${index + 1}`} /> : null;
}
