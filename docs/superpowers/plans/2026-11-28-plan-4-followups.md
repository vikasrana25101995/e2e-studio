# Plan 4 follow-ups

## Deferred from the spec
- "Run till here" / try-run of unsaved editor steps (§6.3), and running a selection (§6.5).
- Crawl behind a login (reuse a recorded session's storage state), and multi-page crawl.
- A Settings screen; usage lives in the Generate panel today.
- PDF requirement docs (spec out of scope).

## Before a hosted launch
- One approved live `generate-tests` call, to confirm the real SDK accepts `zodOutputFormat(...)` in `beta.messages.create` (Plan 2 follow-up). No test calls Claude.
- The packaged build must ship Playwright's `cli.js` and a browser for record mode (same packaging item as the runner).

## Minors
- Password masking is a name heuristic. A secret typed into a field without a password-like name is saved as typed; the draft is saved to Supabase right after recording, before the user sees it in the editor. Only fills into targets whose name matches password, passcode, passphrase, secret, token, pin, otp, key, api key, cvc, cvv, card or ssn are masked; the Recording tab shows the text sent to the AI.
- `locator.press('Enter')` still becomes a page-level press (Plan 1 m5, a spec limitation).
- `check` still maps to click, `exact` is dropped, and `toHaveText` / `toContainText` both map to `expectText` (Plan 1 T3).
- A crawl snapshot over 100,000 characters is cut off, not summarised.
- The element palette always inserts a click step.
- Usage refreshes after each generate call, not live for teammates.
- The "Retry saving" button has no UI test; `saveDrafts` is covered by an integration test.

## Local dev
- After editing `packages/steps` while `supabase start` is running, the local edge runtime can serve a stale copy (BOOT_ERROR, then AI_UNAVAILABLE). Run `docker restart supabase_edge_runtime_e2e-studio`.

## From the final review (parked)
- The recorder kills codegen early on any stderr line matching `/Executable doesn't exist|does not support/i`; narrow it to "Executable doesn't exist" if a harmless warning ever matches.
- "Retry saving" can save a test twice if `saveDrafts` throws (not just returns failures) partway through a multi-source retry.
- Switching project or tab drops unsaved generated tests without the discard confirm.
- The `card` mask word is unanchored ("Discard", "Scorecard" get masked, with a warning): safe but noisy.
- No renderer test covers the failed-save / confirm / retry paths.
