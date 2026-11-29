// ONE real Claude call through the local stack, to confirm the live SDK accepts
// zodOutputFormat(...) in beta.messages.create (Plan 2 follow-up). It costs real tokens:
// run it only after the project owner has said yes.
// Needs: ANTHROPIC_API_KEY in supabase/functions/.env, then the edge runtime restarted
// (`docker restart supabase_edge_runtime_e2e-studio`, or `supabase functions serve`).
// Usage: npm run smoke:fn:live
const url = Deno.env.get('SUPABASE_URL') ?? 'http://127.0.0.1:54321';
const anon = Deno.env.get('SUPABASE_ANON_KEY');
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!anon || !service) throw new Error('Set SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY (from `supabase status -o env`)');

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
const headers = (key: string, token?: string): HeadersInit => ({
  apikey: key,
  'content-type': 'application/json',
  authorization: `Bearer ${token ?? key}`,
});

const signup = await call('/auth/v1/signup', {
  method: 'POST',
  headers: { apikey: anon, 'content-type': 'application/json' },
  body: JSON.stringify({ email: `live-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() }),
});
const token: string | undefined = signup.body?.access_token;
check(token, 'signup returns a session', signup);

const team = await call('/rest/v1/rpc/create_team', { method: 'POST', headers: headers(anon, token), body: JSON.stringify({ p_name: 'Live smoke' }) });
const teamId: string = team.body;
check(typeof teamId === 'string', 'create_team returns the team id', team);

// Admin-only: the service role raises this team's monthly limit enough for one call.
const raise = await call(`/rest/v1/teams?id=eq.${teamId}`, {
  method: 'PATCH',
  headers: { ...headers(service), prefer: 'return=minimal' },
  body: JSON.stringify({ monthly_token_limit: 200000 }),
});
check(raise.status === 204, 'service role raises the token limit', raise);

const input = { kind: 'description', text: 'A login page with email and password fields and a Login button; a wrong password shows an error.', baseUrl: 'http://localhost:3000/' };
const res = await call('/functions/v1/generate-tests', { method: 'POST', headers: headers(anon, token), body: JSON.stringify({ teamId, input }) });
check(res.status === 200, 'generate-tests answers 200 (a real Claude call)', res);
check(Array.isArray(res.body?.tests) && res.body.tests.length > 0, 'at least one valid test came back', res.body);
console.log(`tests: ${res.body.tests.length}, rejected: ${res.body.rejected?.length ?? 0}`);
console.log(`first test: ${res.body.tests[0].title} (${res.body.tests[0].steps.length} steps)`);

const usage = await call(`/rest/v1/ai_usage?team_id=eq.${teamId}&select=input_tokens,output_tokens`, { method: 'GET', headers: headers(service) });
check(Array.isArray(usage.body) && usage.body.length > 0, 'ai_usage recorded the tokens', usage.body);
console.log(`tokens: ${usage.body.map((u: { input_tokens: number; output_tokens: number }) => `${u.input_tokens} in / ${u.output_tokens} out`).join(', ')}`);
console.log('LIVE SMOKE OK');
