import { useEffect, useState } from 'react';
import type { TestCase } from '@e2e-studio/steps';
import { describeStep } from '@e2e-studio/steps';
import { AiError, generateTests, getAiBudget, saveDrafts, type AiBudget, type AiInputKind, type Project, type Rejected } from './data.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { db } from './supabase.ts';

export interface Assist { text: string; elements: string[] }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KINDS: { kind: AiInputKind; label: string }[] = [
  { kind: 'description', label: 'Description' },
  { kind: 'crawl', label: 'Page crawl' },
  { kind: 'doc', label: 'Requirements doc' },
  { kind: 'recording', label: 'Recording' },
];
// Spec §6.2: these two mean "continue by hand"; anything else is an ordinary error.
const FALLBACK = new Set(['BUDGET_EXCEEDED', 'AI_UNAVAILABLE']);
const EMPTY: Record<AiInputKind, string> = { description: '', crawl: '', doc: '', recording: '' };

type Source = 'ai' | 'recorded';
interface Result { saved: number; rejected: Rejected[]; warnings: string[]; failed: { test: TestCase; error: string; source: Source }[] }
const MAX_INPUT = 100_000;

export function GeneratePanel(props: { project: Project; onSaved: () => void; onManual: (a: Assist) => void; onClose: () => void; onUnsaved: (n: number) => void }) {
  const { project } = props;
  const [kind, setKind] = useState<AiInputKind>('description');
  const [texts, setTexts] = useState(EMPTY);
  const [path, setPath] = useState('');
  const [elements, setElements] = useState<string[]>([]);
  const [budget, setBudget] = useState<AiBudget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const text = texts[kind];
  const setText = (k: AiInputKind, v: string) => setTexts((t) => ({ ...t, [k]: v }));
  const loadBudget = () => getAiBudget(db, project.team_id).then(setBudget, (e) => setError(messageOf(e)));

  useEffect(() => {
    void loadBudget();
  }, [project.team_id]);

  // The parent confirms before anything drops the panel while paid/recorded tests are still unsaved.
  const unsaved = result?.failed.length ?? 0;
  useEffect(() => {
    props.onUnsaved(unsaved);
  }, [unsaved]);
  useEffect(() => () => props.onUnsaved(0), []);

  const aiOff = budget?.limit === 0;
  const reason = aiOff ? 'AI is not enabled for this team.' : unavailable;

  async function act(label: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    // Keep unsaved tests (they hold paid or recorded steps) until they are saved.
    setResult((r) => (r && r.failed.length ? { saved: 0, rejected: [], warnings: [], failed: r.failed } : null));
    try {
      await fn();
    } catch (e) {
      if (e instanceof AiError && FALLBACK.has(e.code)) setUnavailable(`${e.message}.`);
      else setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  // Failed saves stay in state (with their steps) so "Retry saving" never loses a paid or recorded result.
  async function persist(tests: TestCase[], source: Source, base: { saved: number; rejected: Rejected[]; warnings: string[] }) {
    const r = await saveDrafts(db, project.id, tests, source);
    setResult({ ...base, saved: base.saved + r.saved, failed: [...(result?.failed ?? []), ...r.failed.map((f) => ({ ...f, source }))] });
    props.onSaved();
  }

  const retry = () =>
    act('Saving…', async () => {
      if (!result) return;
      let saved = result.saved;
      const failed: Result['failed'] = [];
      for (const source of ['ai', 'recorded'] as const) {
        const tests = result.failed.filter((f) => f.source === source).map((f) => f.test);
        if (!tests.length) continue;
        const r = await saveDrafts(db, project.id, tests, source);
        saved += r.saved;
        failed.push(...r.failed.map((f) => ({ ...f, source })));
      }
      setResult({ ...result, saved, failed });
      props.onSaved();
    });

  const crawl = () =>
    act('Crawling…', async () => {
      const r = await window.e2e.crawl.start({ baseUrl: project.base_url, path });
      setText('crawl', r.snapshot);
      setElements(r.elements);
    });

  const record = () =>
    act('Recording… close the browser window to finish.', async () => {
      const r = await window.e2e.record.start({ baseUrl: project.base_url });
      if (r.steps.length === 0) throw new Error('Nothing was recorded.');
      const test = { title: `Recorded ${new Date().toLocaleString()}`, steps: r.steps };
      setText('recording', r.steps.map(describeStep).join('\n'));
      await persist([test], 'recorded', { saved: 0, rejected: [], warnings: r.warnings });
    });

  const generate = () =>
    act('Generating…', async () => {
      if (text.length > MAX_INPUT) throw new Error('Input is too long (max 100,000 characters).');
      const r = await generateTests(db, project.team_id, { kind, text, baseUrl: project.base_url });
      setUnavailable(null);
      await persist(r.tests, 'ai', { saved: 0, rejected: r.rejected, warnings: [] });
      void loadBudget();
    });

  return (
    <section className="panel" aria-label="Generate tests">
      <div className="row">
        <h2>Generate tests</h2>
        <span className="spacer" />
        {budget && !aiOff && <UsageLine budget={budget} />}
        <button onClick={props.onClose}>Close</button>
      </div>
      {reason && (
        <div role="alert" className="banner">
          <span>AI unavailable: {reason} Continue in manual mode.</span>
          <button onClick={() => props.onManual({ text, elements })}>Continue manually</button>
        </div>
      )}
      <div role="tablist">
        {KINDS.map((k) => (
          <button key={k.kind} role="tab" aria-selected={kind === k.kind} className={kind === k.kind ? 'active' : ''} onClick={() => setKind(k.kind)}>
            {k.label}
          </button>
        ))}
      </div>
      {kind === 'description' && (
        <label>
          What should be tested?
          <textarea rows={6} value={text} onChange={(e) => setText('description', e.target.value)} />
        </label>
      )}
      {kind === 'doc' && (
        <>
          <label>
            Requirements
            <textarea rows={10} value={text} onChange={(e) => setText('doc', e.target.value)} />
          </label>
          <label>
            Load a .txt or .md file
            <input
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then((t) => setText('doc', t), (err) => setError(messageOf(err)));
              }}
            />
          </label>
        </>
      )}
      {kind === 'crawl' && (
        <>
          <div className="row">
            <label>
              Page path or URL
              <input value={path} placeholder="login" onChange={(e) => setPath(e.target.value)} />
            </label>
            <button disabled={!!busy} onClick={() => void crawl()}>Crawl</button>
          </div>
          {text && <p className="muted">Found {elements.length} elements.</p>}
        </>
      )}
      {kind === 'recording' && (
        <>
          <div className="row">
            <button disabled={!!busy} onClick={() => void record()}>Record</button>
            <span className="muted">Recording works without AI.</span>
          </div>
          {text && (
            <>
              <h3>Recorded steps</h3>
              <pre aria-label="Recorded steps">{text}</pre>
              <p className="muted">"Add assertions with AI" sends this text to the AI.</p>
            </>
          )}
        </>
      )}
      <div className="row">
        <button className="primary" disabled={!!busy || aiOff || !text.trim()} onClick={() => void generate()}>
          {kind === 'recording' ? 'Add assertions with AI' : 'Generate'}
        </button>
        {busy && <span className="muted">{busy}</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <DownloadBrowser error={error} />
      {result && (
        <div role="status">
          <p>Saved {result.saved} draft test(s). Open each one to review it, then press Save.</p>
          {result.warnings.length > 0 && (
            <ul aria-label="Warnings">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {result.failed.length > 0 && (
            <>
              <ul aria-label="Not saved" className="error">
                {result.failed.map((f, i) => (
                  <li key={i}>{f.test.title}: Not saved: {f.error}</li>
                ))}
              </ul>
              <button disabled={!!busy} onClick={() => void retry()}>Retry saving</button>
            </>
          )}
          {result.rejected.length > 0 && (
            <ul aria-label="Not generated" className="error">
              {result.rejected.map((r, i) => (
                <li key={i}>{r.title ?? '(untitled)'}: {r.error}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function UsageLine({ budget }: { budget: AiBudget }) {
  const high = budget.used >= budget.limit * 0.8;
  return (
    <span className={high ? 'error' : 'muted'}>
      AI usage this month: {budget.used.toLocaleString('en-US')} / {budget.limit.toLocaleString('en-US')} tokens{high ? ' (over 80%)' : ''}
    </span>
  );
}
