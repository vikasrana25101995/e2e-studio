# Releasing E2E Studio

## Build
1. Point the build at the hosted project: `export VITE_SUPABASE_URL=https://<project>.supabase.co VITE_SUPABASE_ANON_KEY=<anon key>`.
2. `npm run package -w @e2e-studio/desktop` → `apps/desktop/release/mac*/E2E Studio.app` (unsigned).
3. `npm run smoke:package` → `PACKAGE SMOKE OK`.
For a local test build, `npm run package` from the repo root bakes in the local Supabase stack.
- `electron` is pinned to an exact version in `apps/desktop/package.json`: electron-builder refuses a version range for a hoisted Electron. Bump it by editing the exact version.

## Hosted Supabase settings
- Email confirmation must stay on: invites match only confirmed emails, and with confirmations off an address is confirmed at sign-up.
- Deploy the function with its `ANTHROPIC_API_KEY` secret; raise a team's `monthly_token_limit` with SQL.

## Manual check of the packaged app (the fuses block automated driving)
1. Open the app, create an account, create a team and a project pointing at a running site.
2. Add a test with a `fill` of `{{password}}` (a local secret) and run it: live ✓/✗ appear, and the run shows in History.
3. Record a test (Generate with AI → Record): the browser opens and steps come back.
4. With Google Chrome hidden or absent (e.g. a fresh macOS user or a VM), a run says no browser is found, and "Download browser" installs Chromium into the app's user data; the run works afterwards. The download runs in-process (a shim around Playwright's out-of-process downloader) because the RunAsNode fuse is off, so only this check proves it in the packaged app.
5. A second launch of the app focuses the first window.
