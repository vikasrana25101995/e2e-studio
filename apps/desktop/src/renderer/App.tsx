import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { AuthScreen } from './AuthScreen.tsx';
import { db } from './supabase.ts';
import { Workspace } from './Workspace.tsx';

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    void db.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = db.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <p className="muted">Loading…</p>;
  return session ? <Workspace email={session.user.email ?? ''} userId={session.user.id} /> : <AuthScreen />;
}
