# Self-improvement cycle 1

**Not adopted: the test did not show a gain.**

Outcome: not adopted (not_testable)
Started: 2026-12-22T10:38:06.888Z

## Old text: baseline, written by people

~~~
For regex findings such as S8786, a fix usually means removing the ambiguity: anchor the pattern, use a possessive-style rewrite with lookahead, bound the repetition, or split into simple string checks.
~~~

sha256 47bf3095eed8be9bce972f57cb22c10e93342f880c301eacb11062f10429ce2f

## New text: crew-1, written by the crew

~~~
When addressing regex issues such as S8786, ensure that any modifications maintain the intended functionality without introducing new issues or causing build failures. Carefully review the regex patterns for correct syntax and logical flow, avoiding unintended consequences such as unterminated groups or invalid lookaheads. Test the changes thoroughly to confirm that they resolve the original SonarQube issue without creating new problems.
~~~

sha256 9cbd20f45c5596f13b3bf148511caa86b572038da42bc45df50c1dae5ca70d4d

## Why

Added emphasis on maintaining functionality, correct syntax, logical flow, and thorough testing to avoid introducing new issues or causing build failures.

## Learned from

- e788e23518
- 1f457d333e-r1
- 0da54ca3b9
- 2391f65164
- 0c24909f99
- de8c3b5998
- 3540c64798
- 52bfc15cb5
- be635af83f
- 2bc62166ae
- ca5db65c49
- 8d8843371a

## Test

Plan recorded: 2026-12-22T10:38:09.490Z
First test launch: 2026-12-22T10:38:26.282Z
Fixer model: us.moonshotai.kimi-k3.1; repair 0; lessons off; crew commit f7b52ecf4ace42d7a61bd42f2e5ee25ae8756140
Rule: MIN_PAIRS 15, MIN_DISCORDANT 5, MIN_EFFECT 4, ALPHA 0.05

| item | crew-1 | baseline |
| --- | --- | --- |
| f4c905fe8a | not kept (SONAR_TIMEOUT) | not kept (TEST_FAIL) |
| daa70b794a-r2 | kept | kept |
| 4d0c59ba35 | kept | kept |
| 799f9f181e-r1 | kept | kept |
| a69146fd39-r1 | kept | kept |
| 127ca9b08e-r1 | kept | kept |
| 869070e8df-r1 | kept | kept |
| cbdf09b589-r1 | kept | kept |
| ed9cd99a81-r1 | kept | kept |
| 9702d5fd94-r1 | kept | kept |
| 382856af8e | kept | not kept (BUILD_FAIL) |
| 2ed7999219 | kept | kept |
| 35cec87492 | not kept (GATE_FAILED) | not kept (LINT_FAIL) |
| 259621ff13 | kept | kept |
| 01f9bf6d30 | kept | kept |
| 0b4c63493e | kept | kept |
| 80ebf0e969 | kept | kept |
| 0d5576d07b | kept | kept |
| fc488c4f3a | kept | kept |
| 036f0cc60b | kept | kept |

## Numbers

- n (counted pairs): 19
- b (only crew-1 kept): 1
- c (only baseline kept): 0
- effect: 5.3 points (95% interval -5.0 to 5.3)
- p (the new text helps): 0.500000
- p (the new text harms): 1.000000
