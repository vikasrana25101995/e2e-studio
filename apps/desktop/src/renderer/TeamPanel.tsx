import { useEffect, useState, type FormEvent } from 'react';
import { inviteMember, listMembers, listTeamInvites, removeMember, revokeInvite, setMemberRole, type Member, type Team } from './data.ts';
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
      <div>
        <button className="danger" onClick={() => void leave()}>Leave team</button>
      </div>
    </section>
  );
}
