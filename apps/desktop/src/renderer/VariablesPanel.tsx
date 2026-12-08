import { useEffect, useState, type FormEvent } from 'react';
import { deleteVariable, listVariables, setVariable, type Variable } from './data.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function VariablesPanel({ projectId }: { projectId: string }) {
  const [vars, setVars] = useState<Variable[]>([]);
  const [secretNames, setSecretNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = () =>
    Promise.all([listVariables(db, projectId), window.e2e.secrets.list(projectId)])
      .then(([v, s]) => {
        setVars(v);
        setSecretNames(s);
        setError(null);
      })
      .catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void reload();
  }, [projectId]);

  const act = (p: Promise<unknown>) =>
    p.then(reload).catch((e) => {
      setError(messageOf(e));
      throw e;
    });

  return (
    <section className="panel">
      {error && <p role="alert" className="error">{error}</p>}
      <h2>Variables</h2>
      <p className="muted">Use as {'{{name}}'} in steps. Shared with your team.</p>
      <table className="vars-table">
        <tbody>
          {vars.map((v) => (
            <tr key={v.key}>
              <td className="var-name"><code>{v.key}</code></td>
              <td className="var-value"><span title={v.value}>{v.value}</span></td>
              <td className="var-delete">
                <button aria-label={`Delete variable ${v.key}`} onClick={() => void act(deleteVariable(db, projectId, v.key)).catch(() => {})}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddForm kind="Variable" onAdd={(k, v) => act(setVariable(db, projectId, k, v))} />

      <h2>Secrets</h2>
      <p className="muted">Encrypted on this computer only. Values are never shown or uploaded.</p>
      <ul>
        {secretNames.map((k) => (
          <li key={k} className="row">
            <code>{k}</code>
            <button aria-label={`Delete secret ${k}`} onClick={() => void act(window.e2e.secrets.remove(projectId, k)).catch(() => {})}>✕</button>
          </li>
        ))}
      </ul>
      <AddForm kind="Secret" onAdd={(k, v) => act(window.e2e.secrets.set(projectId, k, v))} />
    </section>
  );
}

function AddForm({ kind, onAdd }: { kind: 'Variable' | 'Secret'; onAdd: (key: string, value: string) => Promise<unknown> }) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await onAdd(key.trim(), value);
      setKey('');
      setValue('');
    } catch {
      // error already shown by the panel; keep the inputs so the user can fix them
    }
  }
  return (
    <form className="row" onSubmit={submit}>
      <input aria-label={`${kind} name`} placeholder="name" required pattern="[A-Za-z0-9_.\-]+" value={key} onChange={(e) => setKey(e.target.value)} />
      <input
        aria-label={`${kind} value`}
        placeholder="value"
        type={kind === 'Secret' ? 'password' : 'text'}
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit">Add {kind.toLowerCase()}</button>
    </form>
  );
}
