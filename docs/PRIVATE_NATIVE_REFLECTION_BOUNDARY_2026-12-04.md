# Native CASS reflection: copied-bank isolation boundary (2026-12-04)

**Repository/branch:** `Meowdroid/cass_memory_system`, `opencode-native-memory`. Original installed source `e60b658bddcfe1e9cfbafd2c5f8f61e43ca8a829`. This is a fail-closed **native reflection safety fix** and a local source test, **not a service rollout** or proof that CASS benefits engineering outcomes.

## Original failure, and exact private recovery

A CASS 0.6.1 configuration cloned to a private `CASS_MEMORY_HOME` retained absolute `playbookPath`, `diaryDir` and `cliSubprocessCwd` fields from a historical Stage 3 test bank. The original native `cm reflect --session` processed one actual completed OpenCode Executor export and wrote one new draft rule into the **historical test bank** rather than its intended private copy. The absolute `playbookPath` took priority over the environment-selected home; the retained `reflectionCommit.owner` was also historical. The incident was limited to a prior isolated experiment, not production, but is a real isolation failure.

The historical bank had original SHA-256 `49622cd7735864f819ac122e77d727e6591d1fc062008454a6f4c16eb1abaeb2`; after that one native reflection it became `db80b45ebaae8a8826a7ac9034a609d2b8030286073d8cd897fce9573f287ff4`. Independently compared YAML, captured exact changed bytes inside the private experiment, restored the historical YAML atomically with an exact SHA check, and retained the learned draft only in a separately corrected private CASS root. No production bank was promoted or changed.

## Fix

`src/config.ts` exports `assertIsolatedReflectStorage`. When `CASS_MEMORY_HOME` is explicitly set, it canonicalizes the selected private home, rejects `playbookPath` and `diaryDir` outside that home, follows existing file/directory symlink targets, and verifies that an existing playbook's persisted `metadata.reflectionCommit.owner` cannot refer outside the same home. The playbook is read through the existing bounded YAML parser; no new launcher, collector, memory stage or custom database. `src/commands/reflect.ts` calls the check before resource accounting, model inference, session processing or any storage commit. A missing playbook is permitted for first-time initialization. The normal default without an explicit `CASS_MEMORY_HOME` remains as before.

This is an **authority boundary** for a specifically selected global memory home, not a model-causality guarantee. Explicitly configured `cliSubprocessCwd` outside the private home still requires operator preflight because it can be a distinct sandbox for the legitimate CLI provider; it is not treated as a playbook write target. No production config was changed.

## Tests and original native verification

- Frozen new `test/reflect-private-home.test.ts`: **RED** on original source (new boundary absent); **4/4 PASS** with fix: copied absolute foreign playbook, foreign diary, foreign persisted reflection owner, and positive private-root behavior.
- Existing `test/reflect-command.integration.test.ts` verifies a real stubbed native reflect adds a valid local rule and writes a processed log. Its path assertion was corrected to compare `JSON.stringify(sessionPath)` so Windows JSONL backslash escaping is interpreted correctly. **Targeted 5/5 PASS** with the new test.
- Broader affected suite: `bun test --isolate test/config-security.test.ts test/config.test.ts test/reflect-private-home.test.ts test/reflect-command.integration.test.ts test/reflection-commit.test.ts` -> **166 PASS, 2 platform SKIP, 0 FAIL**, exit 0. `tsc --noEmit` and Git whitespace checks PASS.
- Wider experiment including `test/reflect.test.ts`: **222 PASS, 2 SKIP, 8 FAIL**. The same **exact eight** `reflect.test.ts` failures reproduce on untouched frozen `e60b658` (56 PASS, 8 FAIL), in provider SDK compatibility and legacy `reflectOnSession` cases. Do not label the full suite PASS or attribute those unrelated baseline defects to the isolation fix.
- Compiled an **independent, unused native test binary** `cm-private-root-qa.exe` from the patched source, version 0.6.1, 134,762,496 bytes. Against a disposable copied global config targeting a separate **disposable historical playbook fixture**, a real `cm reflect --session <original native export> --json` returned nonzero **before mutation**; SHA-256 of the foreign fixture stayed exactly `49622cd7735864f819ac122e77d727e6591d1fc062008454a6f4c16eb1abaeb2`. The primary installed `cm.exe` and serving memory banks were never rebuilt, restarted or enrolled.

## Acceptance limit

Native CASS storage isolation against accidental copied-config routing is supported by the real compiled negative smoke and test suite. Correcting or retiring an *existing* learned rule, attributable model benefit, cross-session exact-once learning, autonomous skill evolution and automatic production memory rollout remain **NOT_PROVEN/NO-GO**. Original session exports and private candidate banks remain local; no raw sessions, credentials or native model output are committed.
