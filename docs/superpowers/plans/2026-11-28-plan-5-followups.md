# Plan 5 follow-ups

## Still open from earlier plans
- Realtime live view for teammates; offline banner and queue; "Download browser" action (3b).
- Packaging (Playwright + browser in the app), Electron hardening, `{{secret}}` confinement (3a/3b).
- Team management: invite / leave team, last-owner guard (2/3b).
- Heartbeat `backgroundThrottling` and client-clock skew (3b).

## Minors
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
