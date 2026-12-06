# Memory G5 acceptance progress

Status: implementation progress published for review; G5 is not accepted yet.

## Changes in this revision

- Preserve a valid processed-log prefix checksum when reloading JSONL so an aged-out late review can be retried after restart.
- Validate late-review workspace ownership before diary, model, feedback, or watermark side effects; fail closed when source workspace identity is unavailable.
- Reject duplicate JSON object keys, including escaped aliases, without treating JSON strings as keys.
- Add regressions for source immutability, idempotent re-review, retry after ledger reload, and foreign-workspace review isolation.
- Reuse a prewarmed native CASS test executable with per-home JSON sidecars on Windows. Keep POSIX fixture behavior, assertions, and existing timeouts.

## DSR evidence

All test commands below were run through DSR 0.2.3. Receipt files and complete logs are retained under `C:\Users\Meow\tools\dsr-state-cass-g5\quality-logs\cass-memory\` on the acceptance host. Their exact local paths and hashes are recorded below. The experiment branch's candidate parent at test time was `d4b7d02bbcea457364cb5a62fbabdbfd983ba65f`.

### Four-check acceptance run

Run `20261207T021940-5Q36cgFf` used source fingerprint `2ebf73820362efaeb275e512ed626a5427e9476665fb09be0c3eaeb2f51bd45e`. It preceded the final test-fixture-only change for the direct stranded-outcome recovery case, so this is not a full-gate result for the exact revision containing this note.

| Gate | Result | Details |
| --- | --- | --- |
| TypeScript typecheck | Passed | `bun run typecheck`, exit 0 |
| Targeted orchestrator/outcome/tracking | Failed | 246 passed, 12 skipped, 19 failed; includes direct native fixture spawn failure and mixed-batch timeout |
| Unit suite | Failed | 3,256 passed, 76 skipped, 157 failed, 3 errors |
| Full suite | Failed | 4,018 passed, 78 skipped, 188 failed, 3 errors |

The full-suite mixed-batch test exceeded its unchanged 5,000 ms limit by 0.64 ms in this run. The direct stranded-outcome test used a cold per-home native executable fixture and failed before the recovery assertions. These fixture paths were then corrected without changing product behavior, assertions, or timeouts.

Receipt: `C:\Users\Meow\tools\dsr-state-cass-g5\quality-logs\cass-memory\20261207T021940-5Q36cgFf\receipt.json`

Receipt SHA-256: `FD30D48298F3D3135411C2E7E1025708AA648442527D1A7948E5947438E4F8A4`

Check log SHA-256 values:

- `check-1.log`: `1A17D5E01836D0377AA4A95B841F16EA67D39C6B599D95CBF5531E9EC0AD2990`
- `check-2.log`: `2B178E6376831F9266417DCD12E1A953D4EC0E54530E6CB8CBF1B9DBB7974BC2`
- `check-3.log`: `1533EB145B6A697CD3510855A11130133BB1D982AD0F629B1AD09961F5255045`
- `check-4.log`: `8DFA5907F7F2001CFC26E0FD596755F0A319DDED70158B89D3F5C4FC2D5B59AD`

### Focused fixture and G5 regressions after correction

Run `20261207T024824-rrAWcRj9` used source fingerprint `3c384fe37216e771b67c59bcae734836a2c299897e76fdebdd632c75aa70a528`. One DSR check ran six existing tests: the four G5 regressions, the mixed-batch ownership test, and the stranded legacy outcome recovery test.

- Result: 6 passed, 134 filtered, 0 failed, 109 expectations.
- Mixed-batch ownership test: 4,712.34 ms, within its unchanged 5,000 ms timeout.
- Stranded outcome recovery test: 2,162.50 ms.
- Late-review source replacement: 2,621.57 ms.
- Late-review reopen/idempotence: 3,170.48 ms.
- Retry after reloaded prefix watermark: 2,447.10 ms.
- Foreign-workspace review isolation: 1,565.50 ms.

Receipt: `C:\Users\Meow\tools\dsr-state-cass-g5\quality-logs\cass-memory\20261207T024824-rrAWcRj9\receipt.json`

Receipt SHA-256: `10572F906080774D3AD122612F496D09532CCD45FBB93141DCDB2418E4CA8156`

Check log SHA-256: `7778EDF204C47589E41A6FD60C5C99D5A99256E16F4D853BA876D7BFF4293F2E`

### Typecheck on the committed fixture revision

After the fixture correction was committed, a separate DSR run typechecked the exact source tree at local commit `7657df60e4bd548e804575c7917a5c27b8fdd251`.

- Result: `bun run typecheck` passed, exit 0, 843 ms.
- Receipt: `C:\Users\Meow\tools\dsr-state-cass-g5\quality-logs\cass-memory\20261207T025308-jOwDmPnJ\receipt.json`
- Receipt SHA-256: `225FD5873366C7CDFB1ED8500E756DEE4F64622C65D2DE708D05706B06BB7EB2`
- Check log SHA-256: `856461ECCCBEE37908225FDE2A228005BEB7BEC70C9769D4716571C960A3FBF9`

## Remaining acceptance work

- Rerun all four configured DSR gates on the exact current source revision. The current focused pass does not supersede the failed full run.
- Classify current full-suite failures against a fresh baseline by exact test name and resolve candidate-caused failures.
- Complete G6's ten independent learning cycles and G7's integration criteria before claiming overall memory acceptance.

No production deployment or OpenCodeStack checkout was changed for this work.
