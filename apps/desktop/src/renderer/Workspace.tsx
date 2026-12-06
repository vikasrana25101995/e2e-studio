import { useEffect, useState, type FormEvent } from 'react';
import {
  acceptInvite,
  createProject,
  createTeam,
  declineInvite,
  failInterruptedRuns,
  listProjects,
  listTeams,
  myInvites,
  type Invite,
  type Project,
  type Team,
} from './data.ts';
import { appOutbox } from './outbox.ts';
import { ProjectView } from './ProjectView.tsx';
import { sendQueued } from './runFlow.ts';
import { db } from './supabase.ts';
import { TeamPanel } from './TeamPanel.tsx';
import { getTheme, setTheme, type Theme } from './theme.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function Workspace({ email, userId }: { email: string; userId: string }) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showTeam, setShowTeam] = useState(false);
  const online = useOnline();
  const [theme, setThemeState] = useState<Theme>(getTheme);
  // Spec §7: queued run results go up on start and whenever the app is back online.
  useEffect(() => {
    if (online) void appOutbox().flush(sendQueued(db)).catch(() => {});
  }, [online]);

  const loadTeams = () => {
    setError(null);
    return listTeams(db)
      .then((t) => {
        setTeams(t);
        setTeamId((current) => current ?? t[0]?.id ?? null);
      })
      .catch((e) => setError(messageOf(e)));
  };

  useEffect(() => {
    void loadTeams();
    // Spec §7: runs this user left running when the app last quit become "failed: interrupted".
    void failInterruptedRuns(db).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    setProjectId(null);
    setProjects([]);
    if (!teamId) return;
    setError(null);
    listProjects(db, teamId)
      .then((ps) => {
        if (!cancelled) setProjects(ps);
      })
      .catch((e) => {
        if (!cancelled) setError(messageOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, [teamId]);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const team = teams?.find((t) => t.id === teamId) ?? null;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><span className="logo" aria-hidden="true">✓</span>E2E Studio</div>
        {teams && teams.length > 1 && (
          <label>
            Team
            <select aria-label="Team" value={teamId ?? ''} onChange={(e) => setTeamId(e.target.value)}>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </label>
        )}
        {teams && teams.length > 0 && (
          <fieldset className="plain stack" disabled={!online}>
            <nav aria-label="Projects" className="stack">
              <h2>Projects</h2>
              <ul>
                {projects.map((p) => (
                  <li key={p.id}>
                    <button className={p.id === projectId ? 'active' : ''} onClick={() => setProjectId(p.id)}>{p.name}</button>
                  </li>
                ))}
              </ul>
            </nav>
            {teamId && (
              <NewProject
                teamId={teamId}
                first={projects.length === 0}
                onCreated={(p) => {
                  setProjects((ps) => [...ps, p]);
                  setProjectId(p.id);
                }}
                onError={setError}
              />
            )}
          </fieldset>
        )}
        <div className="account">
          {team && <button className={showTeam ? 'active' : ''} onClick={() => setShowTeam((s) => !s)}>Team settings</button>}
          <label>
            Theme
            <select
              value={theme}
              onChange={(e) => {
                const t = e.target.value as Theme;
                setTheme(t);
                setThemeState(t);
              }}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <span className="who">{email}</span>
          <button onClick={() => void db.auth.signOut({ scope: 'local' })}>Sign out</button>
        </div>
      </aside>
      <div className="content">
        {!online && <p role="status" className="banner warn">You are offline. Editing is disabled; run results will upload when you are back online.</p>}
        {error && <p role="alert" className="error">{error}</p>}
        <fieldset className="plain" disabled={!online}>
          <main>
            <Invites
              onJoined={(id) => {
                setTeamId(id);
                void loadTeams();
              }}
            />
            {teams === null ? (
              <p className="muted">Loading…</p>
            ) : teams.length === 0 ? (
              <CreateTeam
                onCreated={(id) => {
                  setTeamId(id);
                  void loadTeams();
                }}
                onError={setError}
              />
            ) : (
              <>
                {showTeam && team && (
                  <TeamPanel
                    key={team.id}
                    team={team}
                    userId={userId}
                    onClose={() => setShowTeam(false)}
                    onLeft={() => {
                      setShowTeam(false);
                      setTeamId(null);
                      void loadTeams();
                    }}
                  />
                )}
                <div hidden={showTeam && !!team}>
                  {project ? <ProjectView key={project.id} project={project} others={projects.filter((p) => p.id !== project.id)} onUpdated={(p) => setProjects((ps) => ps.map((x) => (x.id === p.id ? p : x)))} /> : <p className="muted">Select or create a project.</p>}
                </div>
              </>
            )}
          </main>
        </fieldset>
      </div>
    </div>
  );
}

function CreateTeam({ onCreated, onError }: { onCreated: (id: string) => void; onError: (m: string | null) => void }) {
  const [name, setName] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    onError(null);
    try {
      onCreated(await createTeam(db, name.trim()));
    } catch (err) {
      onError(messageOf(err));
    }
  }
  return (
    <form className="stack panel" style={{ maxWidth: 420 }} onSubmit={submit}>
      <h1>Create your first team</h1>
      <label>
        Team name
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className="primary">Create team</button>
    </form>
  );
}

function NewProject(props: { teamId: string; first: boolean; onCreated: (p: Project) => void; onError: (m: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    props.onError(null);
    try {
      props.onCreated(await createProject(db, props.teamId, name.trim(), baseUrl.trim()));
      setName('');
      setBaseUrl('');
      setOpen(false);
    } catch (err) {
      props.onError(messageOf(err));
    }
  }
  if (!open && !props.first)
    return (
      <button className="new-project" onClick={() => setOpen(true)}>
        <span aria-hidden="true">+</span> New project
      </button>
    );
  return (
    <form className="stack new-project-form" onSubmit={submit}>
      <label>
        Project name
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Base URL
        <input required placeholder="http://localhost:3000" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </label>
      <div className="row">
        <button type="submit" className="primary">Add project</button>
        {!props.first && <button type="button" onClick={() => setOpen(false)}>Cancel</button>}
      </div>
    </form>
  );
}

function Invites({ onJoined }: { onJoined: (teamId: string) => void }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => myInvites(db).then(setInvites).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void load();
  }, []);

  async function answer(i: Invite, join: boolean) {
    setError(null);
    try {
      if (join) await acceptInvite(db, i.team_id);
      else await declineInvite(db, i.team_id, i.email);
      if (join) onJoined(i.team_id);
    } catch (e) {
      setError(messageOf(e));
    }
    await load();
  }

  if (invites.length === 0 && !error) return null;
  return (
    <section aria-label="Team invites" className="stack">
      {error && <p role="alert" className="error">{error}</p>}
      {invites.map((i) => (
        <div key={i.team_id} className="banner info">
          You are invited to join {i.team_name}.
          <button className="primary" aria-label={`Join ${i.team_name}`} onClick={() => void answer(i, true)}>Join</button>
          <button aria-label={`Decline ${i.team_name}`} onClick={() => void answer(i, false)}>Decline</button>
        </div>
      ))}
    </section>
  );
}
