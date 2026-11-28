import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
if (!url || !anonKey) {
  throw new Error('VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set (see apps/desktop/.env.example)');
}

// Session lives in main's safeStorage-encrypted auth.json, not in renderer localStorage (Plan 3a ruling).
export const db = createClient(url, anonKey, { auth: { storage: window.e2e.auth } });
