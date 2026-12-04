# Native G5 provenance correction — source fix and isolated original test (2026-12-04)

**Target:** `Meowdroid/cass_memory_system` branch `opencode-native-memory`. Source before changes: `ce3dba9132850ed121d225caf3744a357974415f`. This is a narrow PASS for correcting *unverified historical source rationale*, **not** an automatic memory rollout or a demonstrated prospective engineering improvement.

## Technical change

Integrated two already isolated December research patches from `opencode-agent-stack/memory`: bounded source-rationale visibility (`2026-12-02-cass-stored-provenance`) and native provenance-only correction (`2026-12-03-cass-provenance-correction`). The former shows stored rationales in the reflector input as untrusted, bounded, XML-escaped data without displacing existing selected rule rows. The latter allows one supported `replace` with **unchanged directive text**, a different current original source and an exact visible quoted source fragment. An eligible unvalidated draft's new reasoning replaces its current reasoning, while the old reason, original source and quote hash remain in `provenanceCorrections`. No inferred validation or fabricated helpful/harmful feedback; proven/validated/pinned rules are excluded. The 2026-12-04 native private-home fail-closed write guard remains active.

This corrects *provenance*, not an arbitrary established rule instruction. It is intentionally conservative; it does not prove general automatic belief revision, contradiction inference, or updated skills.

## Independent test evidence

- Source tests copied intact from the earlier frozen patches: `test/reflect-provenance.test.ts` (6 cases), `test/provenance-correction.test.ts` (4 cases). With existing private-bank boundary suite (4 cases), **14 PASS, 0 FAIL**; `tsc --noEmit` PASS.
- Affected regression: `bun test --isolate --timeout 15000 test/config-security.test.ts test/config.test.ts test/provenance-correction.test.ts test/reflect-provenance.test.ts test/reflect-private-home.test.ts test/reflect-command.integration.test.ts test/reflection-commit.test.ts` = **176 PASS, 2 SKIP, 0 FAIL**, exit 0. A prior run at the default five-second timeout had one timing failure in the unchanged real-reflect integration; the same full suite passed with an explicitly higher test timeout, without changing assertions.
- Known wider unrelated `reflect.test.ts` failures: eight LLM SDK compatibility / legacy reflection cases reproduced on untouched frozen fork base `e60b658` in the preceding integration. **Do not report the full suite as PASS.**

## Real native correction on original evidence

One operator-controlled native test binary compiled directly from this source with Bun 1.4.5 (`cm.exe 0.6.1`, not installed). Private bank with six original real learned rules:

- Historical source bank before owner relocation SHA-256: `17dcf2a2470856933f00f452b48a4bd4dad96643d8cc29abeb7b7c1da441a922`.
- The byte-identical historical contents were copied and only the private test copy's `reflectionCommit.owner` rebased to its own root; private pre-reflection SHA-256 `3afb791370a39959343d38113c107ae393f5fe6a34a01e3f4bb8d9f330fbc111`. All effective `playbookPath`, `diaryDir`, `cliSubprocessCwd` and index directories were isolated.
- Original independent 2026-12-03 native Codex audit source SHA-256: `b32272532951e0a0206ad0bffe13b40eb96dc36ded5e5611fa7820fd4f6b73d8`. Source not rewritten, uploaded or committed.
- Actual **unstubbed** compiled native `cm reflect --session <exact original audit> --json` completed successfully: `sessionsProcessed=1`, `deltasGenerated=3`, `applied=1`, `skipped=2`, `errors=[]`.
- Target `b-mx5vuhuh-nfyn1i` corrected historical factual rationale without changing its valid `Global\\`-mutex directive: previous reasoning preserved in exactly one `provenanceCorrections` entry, source sessions **1→2**, all five unrelated rule objects byte-equivalent in parsed content, bullet count **6→6**, **no new rules**, helpful/harmful **0/0**. Corrected private bank SHA-256: `a2943607367396faf259366960c2f9907287ecd3d049236c5fd4a4966fa70b4d`.
- Exact source replay with native LLM disabled: `sessionsProcessed=0`, `deltasGenerated=0`, bank SHA unchanged. `cm why b-mx5vuhuh-nfyn1i --json` returns the corrected active reasoning, two source references and zero feedback; `cm context` without history retrieves the same target rule. Previous unsupported reasoning remains in correction history only, not its active rationale.

The earlier 2026-12-03 native run of this evidence produced one corrected rationale plus a separate new rule. This new run on the **integrated source** produced one correction and no added rule. This is a compatibility/reproducibility test of a previously observed genuine original correction, **not** a new independent task family or counted prospective G6 cycle.

## Decision

**G5 isolated source-provenance correction subgate: PASS. G5 full acceptance: PARTIAL.** Remains to demonstrate *independent fresh agent use of the revised knowledge*, a real later conflicting engineering outcome requiring *directive* retirement or conditional revision, and correct abstention from stale guidance across project and session boundaries. No production memory deployment, current services, global OpenCode settings, skill promotion, fabricated user approval, fake votes or other program stages changed.
