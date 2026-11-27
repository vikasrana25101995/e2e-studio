# Plan 3a follow-ups

## (a) Ruling: session storage

- In 3a, the supabase-js session, including the refresh token, lives in renderer localStorage (`apps/desktop/src/renderer/supabase.ts`).
- Plan 3b passes the user's current `access_token` with each run IPC call. Main and the runner `utilityProcess` never hold a refresh token.
- Plan 3b also adds a `safeStorage`-backed auth storage adapter (main-process IPC) as hardening.
- Until then, the refresh token is readable from the userData LevelDB.

## (b) Plan 3b readiness

- Add an `exports` entry to `packages/runner`.
- Mark `playwright` (and `playwright-core`) as external in `apps/desktop/scripts/build-main.mjs`.
- Build the runner `utilityProcess` as its own esbuild entry, not part of `main.cjs`.

## (c) Plan 3b / packaging minors

- CSP is hardcoded to `127.0.0.1`: derive it from `VITE_SUPABASE_URL` at build time.
- A missing env gives a blank window: fail the build instead.
- Linux `basic_text` safeStorage backend: refuse or warn.
- Single-instance lock (`requestSingleInstanceLock`).
- Windows rename atomicity for `secrets.json`.
- IPC `senderFrame` origin check, when `runTest` lands.
- `{{secret}}` exfiltration through goto URLs: redact or confine.
- Electron fuses: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on.
- Permission handler (`setPermissionRequestHandler` deny all), `will-frame-navigate`, `web-contents-created` guard; CSP `base-uri`, `form-action`, `object-src 'none'`.
- `signOut` scope: `db.auth.signOut()` is global by default; probably want `{ scope: 'local' }`.
- Precedence or rejection for names colliding with built-in `baseUrl`, and for a variable and secret sharing a name.

## (d) Later (editor and UI minors)

- `setField` has no field guard; an empty `ms` becomes 0 (schema validation catches it on save).
- `Field`/`DEFAULTS` duplicate schema knowledge.
- Error list key collisions.
- `deleteTest` is silent on 0 rows.
- Duplicate team after a failed reload; no UI to create a second team.
- Source-preserved-on-update is untested (needed once AI and recorded tests are editable).
- Extra isolation write tests.
- Auth calls lack try/finally.
- `dev.mjs` SIGINT cleanup.
- The e2e creates a real login-keychain item.
- Stale `.tmp` secrets file briefly at the old mode (negligible).
- Secrets keyed by project only, not by user; deleting a project leaves orphans.
- IPC errors show the `Error invoking remote method ...` prefix: strip it in the preload or panel.

## (e) Spec items not yet covered

- Google auth (§2/§3): email only today.
- §7 offline banner with editing disabled (only the offline queue is listed elsewhere).
- Editor check for leftover `{{` in steps.
