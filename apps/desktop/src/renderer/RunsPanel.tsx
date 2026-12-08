import { useEffect, useState } from 'react';
import { describeStep } from '@e2e-studio/steps';
import { deleteRun, listRuns, listRunSteps, screenshotUrl, watchRuns, watchRunSteps, type RunRow, type RunStepRow, type TestRow } from './data.ts';
import type { LiveRun } from './runFlow.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { Description } from './Description.tsx';
import { db } from './supabase.ts';

const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type ShownStep = RunStepRow & { uploadFailed?: boolean; screenshotUrl?: string };

export function RunsPanel({ test, live, onClose }: { test: TestRow; live: LiveRun | null; onClose: () => void }) {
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

  async function removeRun(r: RunRow) {
    if (!window.confirm(`Delete the run from ${new Date(r.started_at).toLocaleString()}? Its steps and screenshots are deleted too.`)) return;
    setError(null);
    try {
      await deleteRun(db, r.id);
      setRuns((rs) => rs.filter((x) => x.id !== r.id));
      if (openRun === r.id) setOpenRun(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }

  return (
    <section className="panel" aria-label={`Runs for ${test.title}`}>
      <div className="toolbar">
        <h2>Runs · {test.title}</h2>
        <span className="spacer" />
        <button className="icon" title="Close" aria-label="Close runs" onClick={onClose}>✕</button>
      </div>
      {test.description && <Description text={test.description} />}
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
            steps={live.steps.map((s) => ({ index: s.index, status: s.status, error: s.error ?? null, screenshot_path: s.screenshotPath ?? null, uploadFailed: s.uploadFailed, screenshotUrl: s.screenshotUrl }))}
          />
        </>
      )}
      <h3>History</h3>
      {runs.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <ul className="history">
          {runs.map((r) => {
            const open = r.id === openRun;
            const when = new Date(r.started_at).toLocaleString();
            return (
              <li key={r.id}>
                <div className="history-row">
                  <button className={open ? 'active' : ''} aria-expanded={open} onClick={() => setOpenRun(open ? null : r.id)}>
                    <span className="caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
                    <span className={`mark ${r.status}`} aria-hidden="true">{r.status === 'passed' ? '✓' : r.status === 'failed' ? '✗' : '…'}</span>
                    {when}
                    {r.duration_ms != null ? ` (${r.duration_ms} ms)` : ''} — {r.status}
                  </button>
                  {(r.status === 'passed' || r.status === 'failed') && (
                    <button className="icon delete-run" title="Delete run" aria-label={`Delete run from ${when}`} onClick={() => void removeRun(r)}>✕</button>
                  )}
                </div>
                {open && <StepList test={test} steps={openSteps} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ponytail: history labels steps with the test's current steps; store step text on run_steps if edits make this misleading.
/** Step-by-step view: the page as a step left it, beside the step list. Follows the newest step until one is picked. */
function StepList({ test, steps }: { test: TestRow; steps: ShownStep[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const hasShot = (s: ShownStep) => Boolean(s.screenshotUrl || s.screenshot_path);
  const shown = steps.find((s) => s.index === picked && hasShot(s)) ?? steps.filter(hasShot).at(-1);
  const label = (s: ShownStep) => (test.steps[s.index] ? describeStep(test.steps[s.index]) : `Step ${s.index + 1}`);
  return (
    <>
      {shown && <PageView step={shown} caption={`After step ${shown.index + 1}: ${label(shown)}`} />}
      <ol className="steps">
        {steps.map((s) => (
          <li key={s.index} className={`${s.status}${s === shown ? ' picked' : ''}`}>
            <span className={`mark ${s.status}`} aria-label={s.status}>{MARK[s.status]}</span>
            {hasShot(s) ? (
              <button className="step-pick" aria-pressed={s === shown} title="Show the page at this step" onClick={() => setPicked(s.index)}>{label(s)}</button>
            ) : (
              <span>{label(s)}</span>
            )}
            {s.error && <p className="error">{s.error}</p>}
            {s.uploadFailed && <p className="muted">Screenshot upload pending (kept on this computer)</p>}
          </li>
        ))}
      </ol>
    </>
  );
}

function PageView({ step, caption }: { step: ShownStep; caption: string }) {
  const [signed, setSigned] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const path = step.screenshotUrl ? null : step.screenshot_path;
  useEffect(() => {
    setSigned(null);
    if (!path) return;
    let cancelled = false;
    screenshotUrl(db, path)
      .then((u) => !cancelled && setSigned(u))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path]);
  useEffect(() => {
    if (!zoomed) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setZoomed(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [zoomed]);
  const url = step.screenshotUrl ?? signed;
  return (
    <figure className={`page-view${zoomed ? ' zoomed' : ''}`}>
      {url ? (
        <button className="page-shot" title={zoomed ? 'Close' : 'Open full size'} aria-label={zoomed ? 'Close full-size screenshot' : 'Open screenshot full size'} onClick={() => setZoomed(!zoomed)}>
          <img className="shot" src={url} alt={`Page after step ${step.index + 1}`} />
        </button>
      ) : (
        <p className="muted">Loading screenshot…</p>
      )}
      <figcaption className={step.status === 'failed' ? 'error' : 'muted'}>{caption}</figcaption>
    </figure>
  );
}
