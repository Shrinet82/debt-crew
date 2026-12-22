# Repair replay: repair1

Corpus: 32 failed first attempts

- Replayed: 32
- Repaired (attempt 2 KEEP): 15
- Repair rate: 46.9% (95% Clopper-Pearson interval 29.1% to 65.3%)

## By source reason

| source reason | replayed | repaired | rate | 95% interval |
| --- | --- | --- | --- | --- |
| BUILD_FAIL | 7 | 3 | 42.9% | 9.9% to 81.6% |
| GATE_FAILED | 11 | 4 | 36.4% | 10.9% to 69.2% |
| NEW_SONAR_ISSUES | 5 | 1 | 20.0% | 0.5% to 71.6% |
| TEST_FAIL | 9 | 7 | 77.8% | 40.0% to 97.2% |

## Excluded sources (0)

- missing commit: 0
- run errors: 0
- window end: 0

## Replays

| source item | source reason | attempt 2 verdict | attempt 2 reason |
| --- | --- | --- | --- |
| 0c24909f99 | NEW_SONAR_ISSUES | KEEP | - |
| 0da54ca3b9 | BUILD_FAIL | KEEP | - |
| 0da54ca3b9-hard1-without | BUILD_FAIL | REJECT | BUILD_FAIL |
| 2391f65164 | NEW_SONAR_ISSUES | REJECT | GATE_FAILED |
| 2391f65164-hard1-with | NEW_SONAR_ISSUES | REJECT | NEW_SONAR_ISSUES |
| 2bc62166ae | GATE_FAILED | KEEP | - |
| 2bc62166ae-hard3-with | GATE_FAILED | REJECT | TEST_FAIL |
| 2bc62166ae-hard3-without | GATE_FAILED | REJECT | TEST_FAIL |
| 3540c64798 | BUILD_FAIL | REJECT | TEST_FAIL |
| 3540c64798-hard1-with | NEW_SONAR_ISSUES | REJECT | NEW_SONAR_ISSUES |
| 52bfc15cb5 | BUILD_FAIL | REJECT | GATE_FAILED |
| 52bfc15cb5-hard1-with | GATE_FAILED | REJECT | GATE_FAILED |
| 52bfc15cb5-hard1-without | GATE_FAILED | REJECT | GATE_FAILED |
| 52bfc15cb5-hard3-with | GATE_FAILED | KEEP | - |
| 5ea359b6ff-after-trial1-with | TEST_FAIL | REJECT | TEST_FAIL |
| 658f93cb4e | GATE_FAILED | REJECT | GATE_FAILED |
| 658f93cb4e-hard1-with | GATE_FAILED | KEEP | - |
| 6ca7f09ca5 | TEST_FAIL | KEEP | - |
| 7be65c372a | BUILD_FAIL | KEEP | - |
| 7be65c372a-hard3-with | BUILD_FAIL | KEEP | - |
| 8d8843371a | NEW_SONAR_ISSUES | REJECT | GATE_FAILED |
| 8d8843371a-hard1-with | GATE_FAILED | REJECT | GATE_FAILED |
| 8d8843371a-hard1-without | GATE_FAILED | REJECT | GATE_FAILED |
| 8d8843371a-hard3-without | TEST_FAIL | REJECT | TEST_FAIL |
| 9e16556d19-after-trial1-without | BUILD_FAIL | REJECT | BUILD_FAIL |
| be635af83f | GATE_FAILED | KEEP | - |
| ca5db65c49 | TEST_FAIL | KEEP | - |
| ca5db65c49-hard1-without | TEST_FAIL | KEEP | - |
| de8c3b5998 | TEST_FAIL | KEEP | - |
| ed218a2e59-after-trial1-with | TEST_FAIL | KEEP | - |
| ed218a2e59-hard2-with | TEST_FAIL | KEEP | - |
| ed218a2e59-hard3-with | TEST_FAIL | KEEP | - |
