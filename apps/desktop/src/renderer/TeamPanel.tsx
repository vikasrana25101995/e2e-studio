import { useEffect, useState, type FormEvent } from 'react';
import { getAiBudget, inviteMember, setTeamAi, teamAiKeySet, listMembers, listTeamInvites, removeMember, revokeInvite, setMemberRole, type AiBudget, type Member, type Team } from './data.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TeamPanel({ team, userId, onLeft, onClose }: { team: Team; userId: string; onLeft: () => void; onClose: () => void }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const owner = members.some((m) => m.user_id === userId && m.role === 'owner');

  const load = () =>
    Promise.all([listMembers(db, team.id), listTeamInvites(db, team.id)])
      .then(([m, i]) => {
        setMembers(m);
        setInvites(i);
      })
      .catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void load();
  }, [team.id]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    }
  };

  async function invite(e: FormEvent) {
    e.preventDefault();
    const to = email.trim().toLowerCase();
    if (await act(() => inviteMember(db, team.id, to))) {
      setEmail('');
      setNotice(`Invite sent to ${to}`);
    }
  }

  async function leave() {
    if (!window.confirm(`Leave ${team.name}?`)) return;
    setError(null);
    try {
      await removeMember(db, team.id, userId);
      onLeft();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  return (
    <section aria-label="Team settings" className="stack panel">
      <div className="row">
        <h1>{team.name}</h1>
        <span className="spacer" />
        <button aria-label="Close team settings" onClick={onClose}>Close</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <h2>Members</h2>
      <table>
        <thead>
          <tr><th>Email</th><th>Role</th><th /></tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.user_id}>
              <td>{m.email}</td>
              <td>{m.role}</td>
              <td className="row">
                {owner && m.role === 'member' && (
                  <button aria-label={`Make ${m.email} an owner`} onClick={() => void act(() => setMemberRole(db, team.id, m.user_id, 'owner'))}>
                    Make owner
                  </button>
                )}
                {owner && m.user_id !== userId && (
                  <button
                    className="danger"
                    aria-label={`Remove ${m.email}`}
                    onClick={() => window.confirm(`Remove ${m.email} from ${team.name}?`) && void act(() => removeMember(db, team.id, m.user_id))}
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {owner && (
        <>
          <form className="row" onSubmit={invite}>
            <label>
              Invite by email
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <button type="submit">Invite</button>
          </form>
          {invites.length > 0 && (
            <>
              <h2>Pending invites</h2>
              <ul>
                {invites.map((i) => (
                  <li key={i} className="row">
                    {i}
                    <button aria-label={`Revoke invite ${i}`} onClick={() => void act(() => revokeInvite(db, team.id, i))}>Revoke</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <AiSettings teamId={team.id} owner={owner} />
      <div>
        <button className="danger" onClick={() => void leave()}>Leave team</button>
      </div>
    </section>
  );
}

/** Owners bring the team's own Anthropic key (kept encrypted on the server) and set its monthly limit. */
function AiSettings({ teamId, owner }: { teamId: string; owner: boolean }) {
  const [budget, setBudget] = useState<AiBudget | null | undefined>(undefined);
  const [hasKey, setHasKey] = useState(false);
  const [key, setKey] = useState('');
  const [limit, setLimit] = useState('1000000');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () =>
    Promise.all([getAiBudget(db, teamId), teamAiKeySet(db, teamId)]).then(
      ([b, k]) => {
        setBudget(b);
        setHasKey(k);
        if (k && b) setLimit(String(b.limit));
      },
      (e) => {
        setBudget(null);
        setError(messageOf(e));
      },
    );

  useEffect(() => {
    void load();
  }, [teamId]);

  async function save(e: FormEvent, removing = false) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const n = Number(limit);
    if (!removing && (!Number.isInteger(n) || n < 0)) return setError('Monthly token limit must be a whole number, 0 or more.');
    if (removing && !window.confirm('Remove the team’s API key? AI turns off until a key is saved again.')) return;
    setBusy(true);
    try {
      await setTeamAi(db, teamId, removing ? '' : key.trim() || null, removing ? 0 : n);
      setKey('');
      setNotice(removing ? 'API key removed. AI is off.' : 'AI settings saved.');
      await load();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (budget === undefined) return null;
  const on = !!budget && budget.limit > 0;
  const pct = on ? Math.min(100, Math.round((budget.used / budget.limit) * 100)) : 0;
  return (
    <section aria-label="AI" className="stack">
      <div className="row">
        <h2>AI test generation</h2>
        <span className={`badge ${on ? 'passed' : 'draft'}`} style={{ textTransform: 'none' }}>{on ? 'Enabled' : 'Not enabled'}</span>
        {hasKey && <span className="badge">Team API key saved</span>}
      </div>
      {on && (
        <>
          <p className="muted">
            {budget.used.toLocaleString('en-US')} of {budget.limit.toLocaleString('en-US')} tokens used this month ({pct}%).
          </p>
          <div className="meter" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
        </>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {owner ? (
        <form className="stack" aria-label="AI settings" onSubmit={(e) => void save(e)}>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label style={{ flex: '1 1 320px' }}>
              Anthropic API key
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={hasKey ? 'Saved. Type a new key to replace it' : 'sk-ant-…'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <label style={{ flex: '0 1 200px' }}>
              Monthly token limit
              <input type="number" min={0} step={1000} value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
            <button type="submit" className="primary" disabled={busy || (!hasKey && !key.trim())}>Save AI settings</button>
            {hasKey && (
              <button type="button" className="danger" disabled={busy} onClick={(e) => void save(e, true)}>Remove key</button>
            )}
          </div>
          <p className="muted">
            The key is stored encrypted on the server and is never shown again, even to owners. AI usage is billed to that key’s Anthropic account.
          </p>
        </form>
      ) : (
        !on && <p className="muted">AI is off for this team. Ask a team owner to add an Anthropic API key here.</p>
      )}
    </section>
  );
}
