# Plan 3b follow-ups

## Deferred from the spec
- Realtime subscription so teammates see a run live (§6.5); today only the runner's own window is live.
- Offline queue for run results (§7) and retry of "upload pending" screenshots (files stay in userData/runs/<runId>).
- "Run till here" / "Try run" from the editor for unsaved steps (§6.3), and running a selection (§6.5).
- "Download browser" action when neither bundled Chromium nor Chrome is available (§7).
- Per-test timeout setting (§7).
- Invite / leave-team UI, last-owner guard, uniform add_team_member response (Plan 2 follow-ups).
- Google auth (§2).

## Security / packaging (carried from Plan 3a §(c))
- `{{secret}}` exfiltration via goto URLs written by a teammate: confine secrets to fill/press values or to base_url's origin.
- Electron fuses, single-instance lock, permission handler, CSP derived from VITE_SUPABASE_URL, Linux basic_text backend.
- Packaged build must ship Playwright (dist/runner.cjs requires it from node_modules).

## Minors
- Heartbeat uses the client clock while the sweep uses server now(); skew > 60s across devices could fail a live run on another device.
- History labels steps with the test's current steps.
- Runner-crash done event reports durationMs 0.
- Users must sign in once after upgrading from 3a (session moved out of localStorage); the old localStorage entry is left behind.
- Runner may post a second `done` if posting the first throws; main ignores messages after the first done.
- If `child.postMessage` throws after `fork`, the orphan child is not killed (set finished + kill in the catch).
- Redaction is literal: secrets that appear escaped or URL-encoded in an error are not masked.
- Switching to the Variables tab mid-run unmounts the Tests pane and loses the live view; a second run is refused by main and recorded as failed.
- Run-step marks use `aria-label` on a span without a role; signed-URL errors for screenshots are hidden.
- A corrupt or undecryptable auth.json is deleted silently (user signs in again); nothing is logged.
