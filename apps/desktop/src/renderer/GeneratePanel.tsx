import { useEffect, useState } from 'react';
import { describeStep } from '@e2e-studio/steps';
import { AiError, generateTests, getAiBudget, saveTest, type AiBudget, type AiInputKind, type Project, type Rejected } from './data.ts';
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

interface Result { saved: number; rejected: Rejected[]; warnings: string[] }

export function GeneratePanel(props: { project: Project; onSaved: () => void; onManual: (a: Assist) => void; onClose: () => void }) {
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

  const aiOff = budget?.limit === 0;
  const reason = aiOff ? 'AI is not enabled for this team.' : unavailable;

  async function act(label: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    setResult(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof AiError && FALLBACK.has(e.code)) setUnavailable(`${e.message}.`);
      else setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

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
      const title = `Recorded ${new Date().toLocaleString()}`;
      await saveTest(db, { projectId: project.id, title, steps: r.steps, status: 'draft', source: 'recorded' });
      setText('recording', r.steps.map(describeStep).join('\n'));
      setResult({ saved: 1, rejected: [], warnings: r.warnings });
      props.onSaved();
    });

  const generate = () =>
    act('Generating…', async () => {
      const r = await generateTests(db, project.team_id, { kind, text, baseUrl: project.base_url });
      setUnavailable(null);
      const rejected = [...r.rejected];
      let saved = 0;
      // A paid result must not vanish on one failed insert: save each, report the rest.
      for (const t of r.tests) {
        try {
          await saveTest(db, { projectId: project.id, title: t.title, steps: t.steps, status: 'draft', source: 'ai' });
          saved++;
        } catch (e) {
          rejected.push({ title: t.title, error: `Not saved: ${messageOf(e)}` });
        }
      }
      setResult({ saved, rejected, warnings: [] });
      props.onSaved();
      void loadBudget();
    });

  return (
    <section aria-label="Generate tests">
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
      <div role="tablist" className="row">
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
        <div className="row">
          <button disabled={!!busy} onClick={() => void record()}>Record</button>
          <span className="muted">Recording works without AI.</span>
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!!busy || aiOff || !text.trim()} onClick={() => void generate()}>
          {kind === 'recording' ? 'Add assertions with AI' : 'Generate'}
        </button>
        {busy && <span className="muted">{busy}</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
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
