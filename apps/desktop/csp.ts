/** Production renderer CSP: only the app's own files and the one Supabase project it was built for. */
export function cspFor(supabaseUrl: string): string {
  const u = new URL(supabaseUrl);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('VITE_SUPABASE_URL must be an http(s) URL');
  const ws = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${u.origin}`,
    `connect-src 'self' ${u.origin} ${ws}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
