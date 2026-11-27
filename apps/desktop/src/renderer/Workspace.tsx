import { db } from './supabase.ts';

export function Workspace({ email }: { email: string }) {
  return (
    <div className="app">
      <header>
        <strong>E2E Studio</strong>
        <span className="spacer" />
        <span className="muted">{email}</span>
        <button onClick={() => void db.auth.signOut()}>Sign out</button>
      </header>
      <main>
        <p className="muted">No team yet.</p>
      </main>
    </div>
  );
}
