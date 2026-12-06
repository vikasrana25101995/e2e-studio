import { useEffect, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listVariables, saveTest, type Project } from './data.ts';
import type { Assist } from './GeneratePanel.tsx';
import { tryRun, type LiveRun } from './runFlow.ts';
import { ACTIONS, changeAction, emptyStep, fieldsFor, parseTimeout, setField, validateSteps, type Action } from './stepForm.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { db } from './supabase.ts';

const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestEditor({ project, testId, assist, onDone }: { project: Project; testId: string | null; assist: Assist | null; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [steps, setSteps] = useState<Step[]>([emptyStep('goto')]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(testId === null);
  const [busy, setBusy] = useState(false);
  const [timeoutSec, setTimeoutSec] = useState('');
  const [headed, setHeaded] = useState(true);
  const [trial, setTrial] = useState<LiveRun | null>(null);
  const [trying, setTrying] = useState(false);

  // Marks belong to the steps they ran; any edit makes them stale.
  useEffect(() => setTrial(null), [steps]);

  useEffect(() => {
    if (!testId) return;
    getTest(db, testId)
      .then((t) => {
        setTitle(t.title);
        setSteps(t.steps);
        setTimeoutSec(t.timeout_ms == null ? '' : String(t.timeout_ms / 1000));
        setLoaded(true);
      })
      .catch((e) => setErrors([messageOf(e)]));
  }, [testId]);

  const update = (i: number, s: Step) => setSteps(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    setSteps(next);
  };

  async function save(status: 'draft' | 'saved') {
    if (busy || trying) return;
    const v = validateSteps(title, steps);
    const t = parseTimeout(timeoutSec);
    const errs = [...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error])];
    if (!v.ok || !t.ok) return setErrors(errs);
    setBusy(true);
    try {
      await saveTest(db, { id: testId ?? undefined, projectId: project.id, title: v.test.title, steps: v.test.steps, status, timeoutMs: t.ms });
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function runTill(n: number) {
    if (trying) return;
    const v = validateSteps(title.trim() || 'Try run', steps.slice(0, n));
    const t = parseTimeout(timeoutSec);
    if (!v.ok || !t.ok) return setErrors([...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error])]);
    setErrors([]);
    setTrying(true);
    try {
      const vars = Object.fromEntries((await listVariables(db, project.id)).map((x) => [x.key, x.value]));
      await tryRun(window.e2e.runs, { project, title: v.test.title, steps: v.test.steps, vars, headed, timeoutMs: t.ms ?? undefined, onUpdate: setTrial });
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setTrying(false);
    }
  }

  async function remove() {
    if (busy || trying || !testId || !window.confirm('Delete this test?')) return;
    setBusy(true);
    try {
      await deleteTest(db, testId);
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setBusy(false);
    }
  }

  const errorList = errors.length > 0 && (
    <ul role="alert" className="error">
      {errors.map((e, i) => (
        <li key={i}>{e}</li>
      ))}
    </ul>
  );

  if (!loaded)
    return errors.length > 0 ? (
      <section>
        {errorList}
        <button onClick={onDone}>Cancel</button>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );

  const editor = (
    <section className="panel">
      <fieldset disabled={trying} className="plain">
      <label>
        Title
        <input style={{ fontSize: 18, fontWeight: 700 }} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="table-card" style={{ overflowX: 'auto' }}>
      <table className="editor-table">
        <thead>
          <tr><th>#</th><th>Action</th><th>Fields</th><th>Result</th><th /></tr>
        </thead>
        <tbody>
          {steps.map((s, i) => {
            const r = trial?.steps.find((x) => x.index === i);
            return (
            <tr key={i} className={r?.status === 'failed' ? 'failed' : ''}>
              <td className="muted">{i + 1}</td>
              <td>
                <select aria-label={`Step ${i + 1} action`} value={s.action} onChange={(e) => update(i, changeAction(s, e.target.value as Action))}>
                  {ACTIONS.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </td>
              <td className="fields">
                {fieldsFor(s.action).map((f) => (
                  <input
                    key={f}
                    aria-label={`Step ${i + 1} ${f}`}
                    placeholder={f}
                    type={f === 'ms' ? 'number' : 'text'}
                    value={String((s as Record<string, unknown>)[f] ?? '')}
                    onChange={(e) => update(i, setField(s, f, e.target.value))}
                  />
                ))}
              </td>
              <td>
                {r && (
                  <>
                    <span className={`mark ${r.status}`} aria-label={`Step ${i + 1} ${r.status}`}>{MARK[r.status]}</span>
                    {r.error && <p className="error">{r.error}</p>}
                    {r.screenshotUrl && <img className="shot" src={r.screenshotUrl} alt={`Try-run screenshot for step ${i + 1}`} />}
                  </>
                )}
              </td>
              <td className="editor-actions">
                <button aria-label={`Run till step ${i + 1}`} disabled={trying} onClick={() => void runTill(i + 1)}>▶</button>
                <button aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}>↑</button>
                <button aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}>↓</button>
                <button aria-label={`Delete step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>✕</button>
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      <button className="add-step" onClick={() => setSteps([...steps, emptyStep('click')])}>Add step</button>
      <div className="row">
        <span className="spacer" />
        <label>
          Step timeout (seconds)
          <input type="number" min={1} max={120} placeholder="10" value={timeoutSec === 'invalid' ? '' : timeoutSec} onChange={(e) => setTimeoutSec(e.target.validity.badInput ? 'invalid' : e.target.value)} />
        </label>
        <label className="row">
          <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} /> Show browser
        </label>
        <button disabled={trying} onClick={() => void runTill(steps.length)}>Try run</button>
      </div>
      </fieldset>
      {trial && (
        <>
          <p role="status" className={`badge ${trial.status}`} style={{ justifySelf: 'start' }}>
            {trial.status === 'running' ? 'Try run running…' : `Try run ${trial.status}`}
            {trial.error ? `: ${trial.error}` : ''}
          </p>
          <DownloadBrowser error={trial.error} />
        </>
      )}
      {errorList}
      <fieldset disabled={trying} className="plain">
      <div className="row">
        <button disabled={busy} onClick={() => void save('draft')}>Save draft</button>
        <button className="primary" disabled={busy} onClick={() => void save('saved')}>Save</button>
        <span className="spacer" />
        {testId && <button className="danger" disabled={busy} onClick={() => void remove()}>Delete</button>}
        <button onClick={onDone}>Cancel</button>
      </div>
      </fieldset>
    </section>
  );
  if (!assist) return editor;
  return (
    <div className="with-aside">
      {editor}
      <aside className="panel" aria-label="Manual mode help">
        <h3>Your input</h3>
        <pre className="input">{assist.text || '(none)'}</pre>
        {assist.elements.length > 0 && (
          <>
            <h3>Elements</h3>
            <p className="muted">Click one to add a click step; change the action if needed.</p>
            <div className="palette">
              {assist.elements.map((el) => (
                <button key={el} disabled={trying} onClick={() => setSteps((s) => [...s, { action: 'click', target: el }])}>{el}</button>
              ))}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
