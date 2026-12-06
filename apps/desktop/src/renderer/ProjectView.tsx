import { useState, type FormEvent } from 'react';
import { updateProject, type Project } from './data.ts';
import { db } from './supabase.ts';
import { TestsPane } from './TestsPane.tsx';
import { VariablesPanel } from './VariablesPanel.tsx';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ProjectView({ project, others, onUpdated }: { project: Project; others: Project[]; onUpdated: (p: Project) => void }) {
  const [tab, setTab] = useState<'tests' | 'variables'>('tests');
  const [editing, setEditing] = useState(false);

  return (
    <>
      <section>
        {editing ? (
          <EditProject
            project={project}
            onDone={(p) => {
              setEditing(false);
              if (p) onUpdated(p);
            }}
          />
        ) : (
          <>
            <div className="project-head">
              <div className="stack" style={{ gap: 4 }}>
                <h1>{project.name}</h1>
                <span className="url">{project.base_url}</span>
              </div>
              <button className="link" onClick={() => setEditing(true)}>Edit project</button>
            </div>
          </>
        )}
        <div role="tablist">
          <button role="tab" aria-selected={tab === 'tests'} className={tab === 'tests' ? 'active' : ''} onClick={() => setTab('tests')}>
            Tests
          </button>
          <button
            role="tab"
            aria-selected={tab === 'variables'}
            className={tab === 'variables' ? 'active' : ''}
            onClick={() => setTab('variables')}
          >
            Variables
          </button>
        </div>
      </section>
      {/* Both panes stay mounted so a run survives tab switches. */}
      <div hidden={tab !== 'tests'}>
        <TestsPane project={project} others={others} />
      </div>
      <div hidden={tab !== 'variables'}>
        <VariablesPanel projectId={project.id} />
      </div>
    </>
  );
}

/** Origin of an http(s) URL; null otherwise, so a bad URL skips the secrets question and fails in updateProject. */
const originOf = (u: string) => {
  try {
    const url = new URL(u);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
};

function EditProject({ project, onDone }: { project: Project; onDone: (p: Project | null) => void }) {
  const [name, setName] = useState(project.name);
  const [baseUrl, setBaseUrl] = useState(project.base_url);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // Secrets are typed only on base_url's origin (spec §4): moving the origin moves where they go.
      const next = originOf(baseUrl.trim());
      if (next && next !== originOf(project.base_url)) {
        const secrets = await window.e2e.secrets.list(project.id);
        if (secrets.length && !window.confirm(`Your local secrets (${secrets.join(', ')}) will be typed on ${next} from now on. Change the base URL?`)) return;
      }
      onDone(await updateProject(db, project.id, { name: name.trim(), baseUrl: baseUrl.trim() }));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack panel" aria-label="Edit project" onSubmit={save}>
      <label>
        Project name
        <input required aria-label="Edit project name" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Base URL
        <input required aria-label="Edit base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>Save project</button>
        <button type="button" onClick={() => onDone(null)}>Cancel</button>
      </div>
    </form>
  );
}
