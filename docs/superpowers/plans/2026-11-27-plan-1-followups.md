# Plan 1 follow-ups (deferred review findings)

Carry these into Plans 2–4. None blocked the Plan 1 merge.

## Controller rulings
- Ruling: keep TypeScript 7.0.2 + @types/node latest — typecheck passes, plan says latest — cost if wrong: pin TS 5.x later. Ruling: Co-Authored-By trailer 'Claude Opus 5.5' is correct per session attribution instruction — cost if wrong: amend messages.
- Ruling: Task 5 launch tries bundled chromium, and if its executable is missing falls back to channel 'chrome' (installed Google Chrome); E2E_BROWSER_CHANNEL env overrides — spec says Chromium-only and Chrome is Chromium — cost if wrong: small launch helper to revise, or pin older Playwright
- Ruling: fix Important #1 with explicit `.ts` import specifiers + `allowImportingTsExtensions` (no build step) — runs under tsx, Vitest, Deno (Plan 2) and Node ≥22.18 type stripping; Electron (Plan 3) bundles anyway — cost if wrong: switch to a tsc build of packages/steps
- Ruling: fix Important #2 by normalising baseUrl to end with '/' once in runTest — spec says goto is relative to base_url, users will type base_url without trailing slash — cost if wrong: a one-line revert

## Deferred minors from task reviews
- Task 1: minor (deferred): describeStep leaves a trailing space when a key is explicitly undefined (screenshot name: undefined)
- Task 1: minor (deferred): @types/node ^26 / TS 7 unpinned; pin if API mismatch appears
- Task 1: minor (deferred): describeStep tested for 2/12 actions
- Task 2: minor (deferred): findMissingVars scans `action` field too (harmless, asymmetric with substituteStep)
- Task 2: minor (deferred): malformed {{ a b }} placeholders neither substituted nor reported — consider leftover-`{{` check
- Task 3: minor (deferred): unquote maps \n/\t to letters n/t
- Task 3: minor (deferred, plan-mandated): check→click and exact:true dropped; toHaveText/toContainText both → expectText (lossy)
- Task 3: minor (deferred): getByText target ending in role word (e.g. "Click the link") tries role first — resolver falls through to text, so still resolves
- Task 3: minor (deferred): codegen branches hover/select/check/toBeHidden/toHaveText untested
- Task 4: minor (deferred): count().catch(()=>0) swallows page-closed errors → misleading "not found"
- Task 4: minor (deferred): describeCandidate doesn't escape quotes in diagnostics
- Task 4: minor (deferred): `role as Role` unchecked cast
- Task 4: minor (deferred): findLocator/resolveTarget lack direct tests (covered by Task 5 integration)
- Task 5: minor (deferred): launch failure rejects runTest instead of returning failed RunResult (callers must catch; Plan 3 maps to "runner crashed")
- Task 5: minor (deferred): hover/select/press/wait/screenshot not exercised in integration tests; fallback branch untested on hosts with bundled Chromium
- Task 5: minor (deferred): expectHidden passes immediately when target absent (by design)
- Task 6: minor (deferred): CLI uncaught errors (unknown flag, missing file, bad JSON/schema, launch failure) exit 1 with stack trace instead of 2 + message
- Task 6: minor (deferred): no automated CLI test

### Minor (new in this review, all fine to defer)

| # | File:line | Issue | Later plan |
|---|---|---|---|
| m1 | execute.ts:20-35 | `resolveTarget(t)` plus the action's own `timeout: t` lets one step take up to 2×timeout. §6.5 says the default timeout is 10s per step. Pass the remaining time to the action, or document it. | Plan 3 (per-test timeout setting) |
| m2 | target.ts:55 | `count()` counts hidden elements. If an earlier candidate matches a hidden node (for example a hidden template with the same text), it wins over a later visible match, and `expectVisible` then times out. | Later, if seen in practice |
| m3 | codegen.ts:71 | Lines that do not start with `await page`/`await expect` are dropped silently. This covers `page.once('dialog', …)` handlers (verified) and popup `const page1 = …` lines. §6.4 says unrecognised lines become warnings. Warn on any non-boilerplate line inside the test body. | Plan 4 |
| m4 | codegen.ts:33,36 | Codegen records absolute URLs (`http://localhost:3000/login`), so recorded tests are tied to one environment. `parseCodegen` takes no base_url to make them relative. | Plan 4 (post-process against project base_url) |
| m5 | codegen.ts:50 | `locator.press('Enter')` becomes a page-level `press`, which loses the target. The spec's `press` step has no target, so this is a spec limitation. It works when focus is already there, as it is after codegen's fill. | Spec note / Plan 4 |
| m6 | execute.ts:48 | The `expectText` error embeds the substituted `value`. If that value came from a secret var, the error would reach `run_steps.error` in Supabase. §4 says secrets never reach Supabase. | Plan 3 (redact secret values from errors) |
| m7 | run.ts:41-42 | When bundled Chromium is missing and Chrome is also missing, the user sees only the Chrome-channel error and the original error is lost. Plan 3 needs a recognisable "missing browser" signal for §7's "Download browser" action. | Plan 3 |
| m8 | run.ts:70-75 | `onStep` fires only for passed or failed steps and is synchronous. Plan 3 must insert the `skipped` rows from the final `RunResult`, and must queue its async Supabase writes in order itself. Not a bug, but worth one line in Plan 3. | Plan 3 |
| m9 | packages/runner/package.json | No `exports` entry, so `@e2e-studio/runner` cannot be imported by name yet. | Plan 3 |
| m10 | run.test.ts:57-70 | §8.2 names "timeout" as one of the three integration tests. It is covered only by expectText-after-timeout, and there is no generic action timeout test (for example click on a covered or disabled element). This is acceptable. | Later |

## Ledger triage (deferred minors)

No deferred minor blocks the merge.

| Ledger item | Verdict |
|---|---|
| T1 describeStep trailing space on explicit `undefined` | Later (cosmetic; Plan 3 UI uses its own rendering) |
| T1 TS 7 / @types/node unpinned | Later. The lockfile pins them; revisit when Plan 3 adds Electron/Vite and their TS peer ranges |
| T1 describeStep tested on 2/12 actions | Later |
| T2 findMissingVars scans `action` | Later (harmless) |
| T2 malformed `{{ a b }}` neither substituted nor reported | Plan 3 (editor-side validation: flag leftover `{{`) |
| T3 unquote turns `\n`/`\t` into the letters n/t | Plan 4 (record mode) |
| T3 check→click, `exact` dropped, toHaveText→expectText lossy | Plan 4 (plan-mandated; revisit with real recordings) |
| T3 getByText target ending in a role word tries role first | Later (falls through correctly) |
| T3 codegen branches untested | Plan 4, together with m3/m4 |
| T4 `count().catch(()=>0)` swallows page-closed errors | Plan 3 (a crash surfaces as a misleading "not found"; distinguish when wiring crash handling) |
| T4 describeCandidate doesn't escape quotes | Later |
| T4 `role as Role` unchecked cast | Later (the Map is a closed set of valid roles) |
| T4 no direct resolver tests | Later (integration covers it) |
| T5 launch failure rejects instead of returning a failed RunResult | Plan 3. This matches spec §7: main catches the process exit and records "runner crashed". Pair it with m7. |
| T5 hover/select/press/wait/screenshot not integration-tested; fallback branch untested where bundled Chromium exists | Later |
| T5 expectHidden passes immediately when the target is absent | By design. Keep. |
| T6 CLI errors exit 1 with a stack trace | Later (debug CLI; Plan 3 replaces it with `--test <id>`) |
| T6 no automated CLI test | Later |

## Recommendations

- Fix Important #1 now while it costs about 10 lines. If you would rather not, write the "always bundle" ruling into the ledger so Plans 2 and 3 do not each rediscover it.
- In Plan 2, generate the tool `input_schema` with `z.toJSONSchema(...)` from `TestCaseSchema` rather than hand-writing it. Strip `$schema` if the API complains.
- In Plan 3, the `utilityProcess` entry should be a thin wrapper:
  - `runTest(test, { baseUrl, vars, outDir, onStep })`, with `onStep` sending a message to parent.
  - A heartbeat `setInterval`.
  - Let launch errors crash the process.
  No changes to `runTest` are needed for that, apart from Important #2 and m7.
- In Plan 4, `parseCodegen` is usable as-is on codegen's JavaScript target. Add base_url relativization (m4) and broader warnings (m3) when record mode lands.

## Assessment

**Ready to merge: With fixes.** Fix Important #1 and #2 first; both are small.

**Reasoning:** The engine is correct against spec §5, §6.5 and §7 for a local runner, and the step schema already works as Plan 2's tool schema. Two foundation defects would surface in later plans:
- Extensionless TS imports that Deno and plain Node can't load.
- base_url path loss on relative `goto`.
Both are small to fix now and costly to discover later.
