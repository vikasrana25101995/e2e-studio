// Runs a command with the local Supabase URL/anon key exported for tests and the Vite build.
import { execFileSync, spawn } from 'node:child_process';

let out;
try {
  out = execFileSync('supabase', ['status', '-o', 'env'], { encoding: 'utf8' });
} catch {
  console.error('Local Supabase is not running. Start it with `supabase start`.');
  process.exit(1);
}
const env = {};
for (const line of out.split('\n')) {
  const m = line.match(/^([A-Z_]+)="?(.*?)"?$/);
  if (m) env[m[1]] = m[2];
}
if (!env.API_URL || !env.ANON_KEY) {
  console.error('Local Supabase is not running. Start it with `supabase start`.');
  process.exit(1);
}
const extra = {
  SUPABASE_URL: env.API_URL,
  SUPABASE_ANON_KEY: env.ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
  VITE_SUPABASE_URL: env.API_URL,
  VITE_SUPABASE_ANON_KEY: env.ANON_KEY,
};
const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...extra } });
child.on('exit', (code) => process.exit(code ?? 1));
