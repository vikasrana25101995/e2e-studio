// End-to-end check of the deployed wiring against the LOCAL stack, without calling Claude:
// a fresh user + team starts with monthly_token_limit = 0 (admin-only to raise), so the owner
// cannot raise it and the function must return BUDGET_EXCEEDED.
// Usage: SUPABASE_ANON_KEY=... deno run --allow-net --allow-env smoke.ts
const url = Deno.env.get('SUPABASE_URL') ?? 'http://127.0.0.1:54321';
const anon = Deno.env.get('SUPABASE_ANON_KEY');
if (!anon) throw new Error('Set SUPABASE_ANON_KEY (from `supabase status -o env`)');

function check(cond: unknown, label: string, detail?: unknown): asserts cond {
  if (!cond) {
    console.error(`FAIL - ${label}`, JSON.stringify(detail));
    Deno.exit(1);
  }
  console.log(`ok - ${label}`);
}

async function call(path: string, init: RequestInit) {
  const r = await fetch(url + path, init);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

const headers = (token?: string): HeadersInit => ({
  apikey: anon,
  'content-type': 'application/json',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});
const fn = (token: string | undefined, body: unknown) =>
  call('/functions/v1/generate-tests', { method: 'POST', headers: headers(token), body: JSON.stringify(body) });

const noAuth = await fn(undefined, {});
check(noAuth.status === 401 && noAuth.body?.error?.code === 'UNAUTHORIZED', 'no token -> 401 UNAUTHORIZED', noAuth);

const signup = await call('/auth/v1/signup', {
  method: 'POST',
  headers: headers(),
  body: JSON.stringify({ email: `smoke-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() }),
});
const token: string | undefined = signup.body?.access_token;
check(token, 'signup returns a session', signup);

const team = await call('/rest/v1/rpc/create_team', { method: 'POST', headers: headers(token), body: JSON.stringify({ p_name: 'Smoke' }) });
const teamId: string = team.body;
check(typeof teamId === 'string', 'create_team returns the team id', team);

const patch = await call(`/rest/v1/teams?id=eq.${teamId}`, {
  method: 'PATCH',
  headers: { ...headers(token), prefer: 'return=minimal' },
  body: JSON.stringify({ monthly_token_limit: 1000000 }),
});
check(patch.status >= 400, 'owner cannot raise the token limit', patch);

const input = { kind: 'description', text: 'Users can log in', baseUrl: 'http://localhost:3000/' };
const over = await fn(token, { teamId, input });
check(over.status === 402 && over.body?.error?.code === 'BUDGET_EXCEEDED', 'new team (limit 0) -> 402 BUDGET_EXCEEDED', over);

const stranger = await fn(token, { teamId: crypto.randomUUID(), input });
check(stranger.status === 403 && stranger.body?.error?.code === 'FORBIDDEN', 'other team -> 403 FORBIDDEN', stranger);

console.log('SMOKE OK');
