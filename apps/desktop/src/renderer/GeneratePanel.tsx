import { useEffect, useState } from 'react';
import type { TestCase } from '@e2e-studio/steps';
import { AiError, generateTests, getAiBudget, saveDrafts, type AiBudget, type AiInputKind, type Project, type Rejected } from './data.ts';
import { DownloadBrowser } from './DownloadBrowser.tsx';
import { db } from './supabase.ts';

export interface Assist { text: string }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KINDS: { kind: AiInputKind; label: string }[] = [
  { kind: 'description', label: 'Description' },
  { kind: 'doc', label: 'Requirements doc' },
];
// Spec §6.2: these two mean "continue by hand"; anything else is an ordinary error.
const FALLBACK = new Set(['BUDGET_EXCEEDED', 'AI_UNAVAILABLE']);
const EMPTY: Record<AiInputKind, string> = { description: '', doc: '' };

interface Result { saved: number; rejected: Rejected[]; failed: { test: TestCase; error: string }[] }
const MAX_INPUT = 100_000;

export function GeneratePanel(props: { project: Project; onSaved: () => void; onManual: (a: Assist) => void; onClose: () => void; onUnsaved: (n: number) => void }) {
  const { project } = props;
  const [kind, setKind] = useState<AiInputKind>('description');
  const [texts, setTexts] = useState(EMPTY);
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

  // The parent confirms before anything drops the panel while paid tests are still unsaved.
  const unsaved = result?.failed.length ?? 0;
  useEffect(() => {
    props.onUnsaved(unsaved);
  }, [unsaved]);
  useEffect(() => () => props.onUnsaved(0), []);

  const aiOff = budget?.limit === 0;
  const reason = aiOff ? 'AI is not enabled for this team. A team owner can add an Anthropic API key in Team settings.' : unavailable;

  async function act(label: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    // Keep unsaved tests (they hold paid steps) until they are saved.
    setResult((r) => (r && r.failed.length ? { saved: 0, rejected: [], failed: r.failed } : null));
    try {
      await fn();
    } catch (e) {
      if (e instanceof AiError && FALLBACK.has(e.code)) setUnavailable(`${e.message}.`);
      else setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  // Failed saves stay in state (with their steps) so "Retry saving" never loses a paid result.
  async function persist(tests: TestCase[], rejected: Rejected[]) {
    const r = await saveDrafts(db, project.id, tests, 'ai');
    setResult({ saved: r.saved, rejected, failed: [...(result?.failed ?? []), ...r.failed] });
    props.onSaved();
  }

  const retry = () =>
    act('Saving…', async () => {
      if (!result) return;
      const r = await saveDrafts(db, project.id, result.failed.map((f) => f.test), 'ai');
      setResult({ ...result, saved: result.saved + r.saved, failed: r.failed });
      props.onSaved();
    });

  const generate = () =>
    act('Generating…', async () => {
      if (text.length > MAX_INPUT) throw new Error('Input is too long (max 100,000 characters).');
      const r = await generateTests(db, project.team_id, { kind, text, baseUrl: project.base_url });
      setUnavailable(null);
      await persist(r.tests, r.rejected);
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
          <button onClick={() => props.onManual({ text })}>Continue manually</button>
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
      <div className="row">
        <button className="primary" disabled={!!busy || aiOff || !text.trim()} onClick={() => void generate()}>
          Generate
        </button>
        {busy && <span className="muted">{busy}</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <DownloadBrowser error={error} />
      {result && (
        <div role="status">
          <p>Saved {result.saved} draft test(s). Open each one to review it, then press Save.</p>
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
