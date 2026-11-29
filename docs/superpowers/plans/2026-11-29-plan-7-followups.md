# Plan 7 follow-ups

## Before a public release
- Code signing and notarization (macOS), signing (Windows); `identity: null` today.
- Auto-update.
- Windows and Linux installers are configured but not built or tested.
- The live `generate-tests` check (`npm run smoke:fn:live`) needs the owner's approval and an Anthropic key; record its result here once run.

## Minors
- The renderer still loads from `file://`, so the `GrantFileProtocolExtraPrivileges` fuse stays on; move to a custom protocol to turn it off.
- Failure screenshots can show a secret typed into a field (pixels cannot be redacted).
- The packaged app is checked by `smoke:package` (layout, fuses) and a manual list; no automated end-to-end run of the packaged build.
- No browser ships in the installer; the first run on a machine without Chrome needs "Download browser" (~150 MB).
- Download browser has no progress indicator; the button shows "Downloading…" until Playwright's installer exits.
- Download browser fails on macOS 13: Playwright 1.65 has no Chromium for it, so those machines need Google Chrome. The app shows Playwright's raw error beside the banner; a friendlier message or a macOS minimum version is still to do.
- The secret origin check compares origins only; a secret is typed on any path of `base_url`'s origin.
- The build is x64 only and uses the default Electron icon.
- The secret pre-flight is skipped when a caller passes no `secretKeys` (today only main runs secrets).
- The secret origin check reads the top frame's URL just before typing; a redirect between the check and the fill, or a cross-origin iframe, is not caught.
- The Download browser note "Browser downloaded. Try again." stays beside the old error until the next run.
- The "records a failing run…" app e2e test was flaky once more during Plan 7 (it now waits on a missing-field lookup, ~20 s).
- Download browser runs Playwright's out-of-process downloader in-process through a shim (the RunAsNode fuse is off); it is tied to Playwright internals and must be rechecked on every Playwright upgrade.
- The manual packaged-app check (docs/release.md) has not been run yet, including Download browser with Chrome hidden.
- Secrets are bound to the project's shared base_url; a teammate who changes base_url to another origin would have a local secret typed there on the next run. Store the origin with the secret to close this.
