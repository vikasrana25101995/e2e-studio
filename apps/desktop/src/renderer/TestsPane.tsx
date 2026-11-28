import { useEffect, useRef, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listTests, listVariables, saveTest, type Project, type TestRow, type TestSummary } from './data.ts';
import { GeneratePanel, type Assist } from './GeneratePanel.tsx';
import { runInApp, type LiveRun } from './runFlow.ts';
import { RunsPanel } from './RunsPanel.tsx';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps, type Action } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestsPane({ project }: { project: Project }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [headed, setHeaded] = useState(false);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<TestRow | null>(null);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [generating, setGenerating] = useState(false);
  const [assist, setAssist] = useState<Assist | null>(null);
  const unsaved = useRef(0);
  // Unsaved generated tests live only in the panel, so ask before anything unmounts it.
  const discardOk = () => unsaved.current === 0 || window.confirm('Some generated tests are not saved. Discard them?');

  const reload = () => listTests(db, project.id).then(setTests).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void reload();
  }, [project.id]);

  async function run(ids: string[]) {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const vars = Object.fromEntries((await listVariables(db, project.id)).map((v) => [v.key, v.value]));
      for (const id of ids) {
        const test = await getTest(db, id);
        setSelected(test);
        setLive(null);
        await runInApp(db, window.e2e.runs, { project, test, vars, headed, onUpdate: setLive });
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setRunning(false);
    }
  }

  async function showRuns(id: string) {
    try {
      setLive(null);
      setSelected(await getTest(db, id));
    } catch (e) {
      setError(messageOf(e));
    }
  }

  const edit = (id: string | 'new') => discardOk() && setEditing(id);

  if (editing) {
    return (
      <TestEditor
        projectId={project.id}
        testId={editing === 'new' ? null : editing}
        assist={editing === 'new' ? assist : null}
        onDone={() => {
          setEditing(null);
          setAssist(null);
          void reload();
        }}
      />
    );
  }

  return (
    <>
      {generating && (
        <GeneratePanel
          key={project.id}
          onUnsaved={(n) => (unsaved.current = n)}
          project={project}
          onSaved={() => void reload()}
          onManual={(a) => {
            if (!discardOk()) return;
            setAssist(a);
            setGenerating(false);
            setEditing('new');
          }}
          onClose={() => discardOk() && setGenerating(false)}
        />
      )}
      <section>
        <div className="row">
          <h2>Tests</h2>
          <span className="spacer" />
          <label className="row">
            <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} /> Show browser
          </label>
          <button disabled={running || tests.length === 0} onClick={() => void run(tests.map((t) => t.id))}>Run all</button>
          <button onClick={() => (!generating || discardOk()) && setGenerating((g) => !g)}>Generate with AI</button>
          <button className="primary" onClick={() => edit('new')}>New test</button>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {tests.length === 0 ? (
          <p className="muted">No tests yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Title</th><th>Status</th><th>Source</th><th /></tr>
            </thead>
            <tbody>
              {tests.map((t) => (
                <tr key={t.id}>
                  <td><button className="link" onClick={() => edit(t.id)}>{t.title}</button></td>
                  <td>{t.status}</td>
                  <td>{t.source}</td>
                  <td className="row">
                    <button aria-label={`Run ${t.title}`} disabled={running} onClick={() => void run([t.id])}>Run</button>
                    <button aria-label={`Runs for ${t.title}`} onClick={() => void showRuns(t.id)}>Runs</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {selected && <RunsPanel key={selected.id} test={selected} live={live} />}
    </>
  );
}

function TestEditor({ projectId, testId, assist, onDone }: { projectId: string; testId: string | null; assist: Assist | null; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [steps, setSteps] = useState<Step[]>([emptyStep('goto')]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(testId === null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!testId) return;
    getTest(db, testId)
      .then((t) => {
        setTitle(t.title);
        setSteps(t.steps);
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
    if (busy) return;
    const v = validateSteps(title, steps);
    if (!v.ok) return setErrors(v.errors);
    setBusy(true);
    try {
      await saveTest(db, { id: testId ?? undefined, projectId, title: v.test.title, steps: v.test.steps, status });
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy || !testId || !window.confirm('Delete this test?')) return;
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
    <section>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <table>
        <thead>
          <tr><th>#</th><th>Action</th><th>Fields</th><th /></tr>
        </thead>
        <tbody>
          {steps.map((s, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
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
              <td className="row">
                <button aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}>↑</button>
                <button aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}>↓</button>
                <button aria-label={`Delete step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button onClick={() => setSteps([...steps, emptyStep('click')])}>Add step</button>
      </div>
      {errorList}
      <div className="row">
        <button disabled={busy} onClick={() => void save('draft')}>Save draft</button>
        <button className="primary" disabled={busy} onClick={() => void save('saved')}>Save</button>
        <span className="spacer" />
        {testId && <button className="danger" disabled={busy} onClick={() => void remove()}>Delete</button>}
        <button onClick={onDone}>Cancel</button>
      </div>
    </section>
  );
  if (!assist) return editor;
  return (
    <div className="with-aside">
      {editor}
      <aside aria-label="Manual mode help">
        <h3>Your input</h3>
        <pre className="input">{assist.text || '(none)'}</pre>
        {assist.elements.length > 0 && (
          <>
            <h3>Elements</h3>
            <p className="muted">Click one to add a click step; change the action if needed.</p>
            <div className="palette">
              {assist.elements.map((el) => (
                <button key={el} onClick={() => setSteps((s) => [...s, { action: 'click', target: el }])}>{el}</button>
              ))}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
