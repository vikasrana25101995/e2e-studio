# Plan 6 follow-ups

## Minors
- Invites are not emailed; the invitee sees them in the app after signing in with that address. An invite matches only a confirmed email (auth.users.email_confirmed_at).
- Every heartbeat (an UPDATE on runs every 15s) makes each open Runs panel for that test re-fetch its history.
- Queued run results (run ids, step errors) stay in this computer's localStorage after sign-out until they upload or are dropped.
- The UI offers no demote; the database lets an owner demote or remove another owner as long as one owner remains, and an owner can leave once another owner exists.
- Two owners leaving at the same moment can both pass the last-owner check (no row lock).
- Deleting the last owner's auth user leaves the team without an owner (cascades skip the guard).
- The outbox is per computer, not per user: if another user signs in before it drains, their session's writes are refused and the entries are dropped.
- "Upload pending" screenshots are not retried; the file stays in userData/runs/<runId>.
- A run cannot start offline (creating the run row needs the network); one already running keeps going and queues its results.
- Clients can still write `heartbeat_at` and `started_at` directly; only the app uses `beat_run`.
- Realtime refreshes re-fetch the whole history list (10 rows) on every change.
- Team invites are loaded only when the app starts; an invite sent while the app is open shows after a reload.
- Realtime channel errors (CHANNEL_ERROR / TIMED_OUT) are ignored; live updates silently stop until the panel is reopened.
- The outbox flushes only on start and on the browser `online` event; if the server is down while the network is up, queued results wait for the next start.
- The outbox keeps an entry on an expired-token error (`JWT expired`, `invalid JWT`) and drops other refusals; other token messages are treated as refusals and dropped.
- The pgTAP suite does not cover demoting the last owner (UPDATE path) or deleting a last owner's auth user.
- Email confirmation must stay on in hosted Supabase: with confirmations off, an address is confirmed at sign-up, so the confirmed-email invite check does not stop someone signing up with another person's address.

## Carried from Plan 5
- Try-run screenshot blob URLs are not revoked (a few per editor session).
- A try run shares main's one-run slot: starting one during a list run shows "A run is already in progress".
- The watchdog budget is generous (2 × timeout per step + 60 s); a hung step is caught, a slow-but-alive run is not cut short.
- History still labels steps with the test's current steps (3b).
- A literal `}}` or `{{` in a step value (e.g. expected page text) is rejected as a malformed placeholder; there is no escape syntax.
- "Run selected" e2e checks that both tests ran, not their order.
- Try-run screenshots are written to userData/runs/<random id>/ and never deleted.
- A try run is not stopped when the editor unmounts from outside (project switch, sign-out); its result is dropped and the runner finishes or hits the watchdog.
- The placeholder check runs only in the editor; AI drafts and recordings are saved without it.
- Starting a try run during a list run shows Electron's wrapped "Error invoking remote method…" text.
- The app e2e runs close to Vitest's 60 s per-test limit on a slow machine: one ordered describe means one slow test cascades into the next ones. The try-run test now has 120 s; one unexplained failure of "records a failing run…" was seen once during the flaky runs.
