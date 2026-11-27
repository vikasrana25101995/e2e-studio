import { useEffect, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listTests, saveTest, type Project, type TestSummary } from './data.ts';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps, type Action } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestsPane({ project }: { project: Project }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => listTests(db, project.id).then(setTests).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    setEditing(null);
    void reload();
  }, [project.id]);

  if (editing) {
    return (
      <TestEditor
        projectId={project.id}
        testId={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null);
          void reload();
        }}
      />
    );
  }

  return (
    <section>
      <div className="row">
        <h2>Tests</h2>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing('new')}>New test</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {tests.length === 0 ? (
        <p className="muted">No tests yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Title</th><th>Status</th><th>Source</th></tr>
          </thead>
          <tbody>
            {tests.map((t) => (
              <tr key={t.id}>
                <td><button className="link" onClick={() => setEditing(t.id)}>{t.title}</button></td>
                <td>{t.status}</td>
                <td>{t.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function TestEditor({ projectId, testId, onDone }: { projectId: string; testId: string | null; onDone: () => void }) {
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

  return (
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
}
