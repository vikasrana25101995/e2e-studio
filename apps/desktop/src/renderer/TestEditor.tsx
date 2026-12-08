import { useEffect, useState } from 'react';
import { parseCodegen, toPlaywright, type Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listVariables, saveTest, type Project } from './data.ts';
import type { Assist } from './GeneratePanel.tsx';
import { tryRun, type LiveRun } from './runFlow.ts';
import { ACTIONS, changeAction, emptyStep, fieldsFor, formatTestVars, parseGroup, parseTags, parseTestJson, parseTestVars, parseTimeout, setField, validateSteps, type Action } from './stepForm.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { db } from './supabase.ts';

const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestEditor({ project, testId, assist, groups = [], onDone }: { project: Project; testId: string | null; assist: Assist | null; groups?: string[]; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [group, setGroup] = useState('');
  const [testVars, setTestVars] = useState('');
  const [steps, setSteps] = useState<Step[]>([emptyStep('goto')]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(testId === null);
  const [busy, setBusy] = useState(false);
  const [timeoutSec, setTimeoutSec] = useState('');
  const [headed, setHeaded] = useState(true);
  const [trial, setTrial] = useState<LiveRun | null>(null);
  const [trying, setTrying] = useState(false);
  const [code, setCode] = useState('');
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // Marks belong to the steps they ran; any edit makes them stale.
  useEffect(() => setTrial(null), [steps]);

  useEffect(() => {
    if (!testId) return;
    getTest(db, testId)
      .then((t) => {
        setTitle(t.title);
        setDescription(t.description ?? '');
        setTags(t.tags.join(', '));
        setGroup(t.group_name ?? '');
        setTestVars(formatTestVars(t.variables));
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

  function importCode() {
    // A JSON object fills the form fields it names; its "code" goes on as Playwright.
    if (code.trim().startsWith('{')) {
      const j = parseTestJson(code);
      if (!j.ok) return setErrors([j.error]);
      const f = j.fields;
      const r = f.code?.trim() ? parseCodegen(f.code, { baseUrl: project.base_url }) : null;
      if (r && r.steps.length === 0) return setErrors(['No steps found in the JSON "code".']);
      setErrors([]);
      setImportWarnings(r?.warnings ?? []);
      if (f.title !== undefined) setTitle(f.title);
      else if (!title.trim() && r?.title) setTitle(r.title);
      if (f.description !== undefined) setDescription(f.description);
      if (f.tags !== undefined) setTags(f.tags);
      if (f.group !== undefined) setGroup(f.group);
      if (f.testVars !== undefined) setTestVars(f.testVars);
      if (r) addSteps(r.steps);
      return setCode('');
    }
    const r = parseCodegen(code, { baseUrl: project.base_url });
    setImportWarnings(r.warnings);
    if (r.steps.length === 0) return setErrors(['No steps found in that code.']);
    setErrors([]);
    addSteps(r.steps);
    if (!title.trim() && r.title) setTitle(r.title);
    setCode('');
  }

  function addSteps(added: Step[]) {
    // A fresh editor holds one blank goto: replace it rather than append after it.
    const blank = steps.length === 1 && steps[0].action === 'goto' && !steps[0].url;
    setSteps(blank ? added : [...steps, ...added]);
  }

  async function save(status: 'draft' | 'saved') {
    if (busy || trying) return;
    const v = validateSteps(title, steps);
    const t = parseTimeout(timeoutSec);
    const tv = parseTestVars(testVars);
    const errs = [...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error]), ...(tv.ok ? [] : [tv.error])];
    if (!v.ok || !t.ok || !tv.ok) return setErrors(errs);
    setBusy(true);
    try {
      await saveTest(db, { id: testId ?? undefined, projectId: project.id, title: v.test.title, steps: v.test.steps, status, timeoutMs: t.ms, description: description.trim() || null, tags: parseTags(tags), group: parseGroup(group), variables: tv.vars });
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
    const tv = parseTestVars(testVars);
    if (!v.ok || !t.ok || !tv.ok) return setErrors([...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error]), ...(tv.ok ? [] : [tv.error])]);
    setErrors([]);
    setTrying(true);
    try {
      // Unsaved edits to this test's variables count, over the project's.
      const vars = { ...Object.fromEntries((await listVariables(db, project.id)).map((x) => [x.key, x.value])), ...tv.vars };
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
      <label className="title-field">
        Title
        <input placeholder="e.g. User can sign in" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Description
        <textarea rows={3} maxLength={2000} placeholder="What this test checks (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label>
        Tags
        <input placeholder="Comma-separated, e.g. smoke, dashboard" value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>
      <label>
        Group
        <input list="test-groups" maxLength={60} placeholder="One group for the tests list, e.g. Communication (optional)" value={group} onChange={(e) => setGroup(e.target.value)} />
        <datalist id="test-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
      </label>
      <label>
        Test variables
        <textarea
          rows={3}
          spellCheck={false}
          className="mono"
          placeholder={'One per line, e.g.\nsearchText=interview\nUsed as {{searchText}}. Overrides a project variable with the same name, for this test only.'}
          value={testVars}
          onChange={(e) => setTestVars(e.target.value)}
        />
        <span className="muted">Shared with your team like project variables: put passwords and tokens under Secrets on the Variables tab instead.</span>
      </label>
      <div className="table-card" style={{ overflowX: 'auto' }}>
      <table className="editor-table">
        <thead>
          <tr><th className="num">#</th><th className="action">Action</th><th>Fields</th>{trial && <th className="result">Result</th>}<th className="editor-actions-head" /></tr>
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
              {trial && <td>
                {r && (
                  <>
                    <span className={`mark ${r.status}`} aria-label={`Step ${i + 1} ${r.status}`}>{MARK[r.status]}</span>
                    {r.error && <p className="error">{r.error}</p>}
                    {r.screenshotUrl && <img className="shot" src={r.screenshotUrl} alt={`Try-run screenshot for step ${i + 1}`} />}
                  </>
                )}
              </td>}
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
      <details className="import">
        <summary>Paste Playwright code or JSON</summary>
        <p className="muted">Paste a Playwright script or test (JavaScript or TypeScript): its steps are added to this test. Or paste JSON to fill the form too: <code>{'{ "title", "description", "tags": [], "group", "variables": {}, "code" }'}</code>, every key optional.</p>
        <textarea aria-label="Playwright code" rows={8} spellCheck={false} placeholder={"await page.goto('/login');\nawait page.getByLabel('Email').fill('me@example.com');"} value={code} onChange={(e) => setCode(e.target.value)} />
        <div className="row">
          <button disabled={!code.trim()} onClick={importCode}>{code.trim().startsWith('{') ? 'Fill from JSON' : 'Convert to steps'}</button>
        </div>
        {importWarnings.length > 0 && (
          <ul aria-label="Import warnings" className="muted">
            {importWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </details>
      <PlaywrightCode title={title.trim() || 'Untitled test'} steps={steps} />
      <div className="run-bar">
        <span className="muted">Try it before saving</span>
        <span className="spacer" />
        <label className="inline">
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
      <div className="row save-bar">
        {testId && <button className="danger" disabled={busy} onClick={() => void remove()}>Delete</button>}
        <span className="spacer" />
        <button onClick={onDone}>Cancel</button>
        <button disabled={busy} onClick={() => void save('draft')}>Save draft</button>
        <button className="primary" disabled={busy} onClick={() => void save('saved')}>Save</button>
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
      </aside>
    </div>
  );
}

/** This test's steps as Playwright code, kept in step with the editor; pasting it back gives the same steps. */
function PlaywrightCode({ title, steps }: { title: string; steps: Step[] }) {
  const [copied, setCopied] = useState(false);
  const code = toPlaywright({ title, steps });
  useEffect(() => setCopied(false), [code]);
  return (
    <details className="import">
      <summary>Playwright code</summary>
      <p className="muted">These steps as a Playwright test. URLs are relative to the project's base URL, and {'{{name}}'} variables stay as written.</p>
      <pre aria-label="Generated Playwright code" className="code">{code}</pre>
      <div className="row">
        <button onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy code'}</button>
      </div>
    </details>
  );
}
