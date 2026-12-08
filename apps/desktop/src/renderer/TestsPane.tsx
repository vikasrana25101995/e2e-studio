import { useEffect, useRef, useState } from 'react';
import { getTest, listTests, listVariables, saveTest, type Project, type TestRow, type TestSummary } from './data.ts';
import { GeneratePanel, type Assist } from './GeneratePanel.tsx';
import { runInApp, type LiveRun } from './runFlow.ts';
import { RunsPanel } from './RunsPanel.tsx';
import { Description } from './Description.tsx';
import { TestEditor } from './TestEditor.tsx';
import { groupTests } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestsPane({ project, others }: { project: Project; others: Project[] }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [headed, setHeaded] = useState(false);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<TestRow | null>(null);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [generating, setGenerating] = useState(false);
  const [assist, setAssist] = useState<Assist | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const unsaved = useRef(0);
  // Unsaved generated tests live only in the panel, so ask before anything unmounts it.
  const discardOk = () => unsaved.current === 0 || window.confirm('Some generated tests are not saved. Discard them?');

  const reload = () =>
    listTests(db, project.id)
      .then((ts) => {
        setTests(ts);
        setPicked((p) => new Set([...p].filter((id) => ts.some((t) => t.id === id))));
      })
      .catch((e) => setError(messageOf(e)));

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
        // A test's own variables win over the project's (local secrets still win over both, in main).
        await runInApp(db, window.e2e.runs, { project, test, vars: { ...vars, ...test.variables }, headed, onUpdate: setLive });
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setRunning(false);
    }
  }

  async function copyTo(id: string, target: Project) {
    setError(null);
    setNotice(null);
    try {
      const t = await getTest(db, id);
      await saveTest(db, { projectId: target.id, title: t.title, steps: t.steps, status: t.status, source: t.source, timeoutMs: t.timeout_ms, description: t.description, tags: t.tags, group: t.group_name, variables: t.variables });
      setNotice(`Copied "${t.title}" to ${target.name}. Check that ${target.name} has the variables it uses.`);
    } catch (e) {
      setError(messageOf(e));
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
  const groups = groupTests(tests);

  const testsTable = (list: TestSummary[]) => (
    <div className="table-card" style={{ overflowX: 'auto' }}>
    <table className="tests-table">
      <thead>
        <tr><th>Test</th><th>Status</th><th>Source</th><th style={{ textAlign: 'right' }}>Actions</th></tr>
      </thead>
      <tbody>
        {list.map((t) => (
          <tr key={t.id}>
            <td>
              <button className="link" onClick={() => edit(t.id)}>{t.title}</button>
              {t.tags.length > 0 && (
                <ul className="tags" aria-label={`Tags for ${t.title}`}>
                  {t.tags.map((tag) => <li key={tag} className="tag">{tag}</li>)}
                </ul>
              )}
              {t.description && <Description text={t.description} />}
            </td>
            <td><span className={`badge ${t.status}`}>{t.status}</span></td>
            <td><span className={`badge ${t.source}`}>{t.source}</span></td>
            <td>
              <div className="actions">
                <input
                  type="checkbox"
                  aria-label={`Select ${t.title}`}
                  checked={picked.has(t.id)}
                  onChange={(e) =>
                    setPicked((p) => {
                      const next = new Set(p);
                      if (e.target.checked) next.add(t.id);
                      else next.delete(t.id);
                      return next;
                    })
                  }
                />
                <button className="icon" title="Run" aria-label={`Run ${t.title}`} disabled={running} onClick={() => void run([t.id])}>▶</button>
                <button className="icon" title="Runs" aria-label={`Runs for ${t.title}`} onClick={() => void showRuns(t.id)}>↺</button>
                {others.length > 0 && (
                  <select
                    className="copy-to"
                    aria-label={`Copy ${t.title} to project`}
                    value=""
                    onChange={(e) => {
                      const target = others.find((p) => p.id === e.target.value);
                      if (target) void copyTo(t.id, target);
                    }}
                  >
                    <option value="" disabled>Copy to…</option>
                    {others.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                )}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );

  if (editing) {
    return (
      <TestEditor
        project={project}
        testId={editing === 'new' ? null : editing}
        assist={editing === 'new' ? assist : null}
        groups={groups.flatMap((g) => (g.name ? [g.name] : []))}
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
      <div className="with-runs">
      <section>
        <div className="toolbar">
          <h2>Tests</h2>
          <span className="spacer" />
          <label className="row">
            <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} /> Show browser
          </label>
          <button disabled={running || picked.size === 0} onClick={() => void run(tests.filter((t) => picked.has(t.id)).map((t) => t.id))}>
            Run selected ({picked.size})
          </button>
          <button className="dark" disabled={running || tests.length === 0} onClick={() => void run(tests.map((t) => t.id))}><span aria-hidden="true">▶</span> Run all</button>
          <button className="soft" onClick={() => (!generating || discardOk()) && setGenerating((g) => !g)}><span aria-hidden="true">✦</span> Generate with AI</button>
          <button className="primary" onClick={() => edit('new')}><span aria-hidden="true">+</span> New test</button>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <p role="status" className="banner info">{notice}</p>}
        {tests.length === 0 ? (
          <p className="panel muted">No tests yet. Create one by hand or generate some with AI.</p>
        ) : (
          groups.length === 1 && groups[0].name === null ? (
            testsTable(tests)
          ) : (
            <div className="test-groups">
              {groups.map((g) => (
                <details key={g.name ?? ''} className="test-group" open>
                  <summary>
                    <span>{g.name ?? 'Ungrouped'}</span>
                    <span className="muted">{g.tests.length} {g.tests.length === 1 ? 'test' : 'tests'}</span>
                  </summary>
                  {testsTable(g.tests)}
                </details>
              ))}
            </div>
          )
        )}
      </section>
      {selected && <RunsPanel key={selected.id} test={selected} live={live} onClose={() => { setSelected(null); setLive(null); }} />}
      </div>
    </>
  );
}
