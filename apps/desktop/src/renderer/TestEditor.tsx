import { useEffect, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, saveTest } from './data.ts';
import type { Assist } from './GeneratePanel.tsx';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps, type Action } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestEditor({ projectId, testId, assist, onDone }: { projectId: string; testId: string | null; assist: Assist | null; onDone: () => void }) {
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
