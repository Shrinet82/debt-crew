# Brief 13b: finish brief 13

Goal: finish brief 13 (rule record + rule pause). You ran out of model requests before the checks passed.

Context:
- Read docs/tirion-sessions/13-rule-record-pause.brief.md again. All its "done when" items still apply.
- `npm test` now has 2 failures:
  1. test/reasons.test.ts "has 21 codes": REASONS now has 22 codes because RULE_PAUSED was added. RULE_PAUSED is required by brief 13, so update this test to 22 and name the new code in the test.
  2. test/step.test.ts "isNotOk and shouldSkipOnEntry handle odd values": `shouldSkipOnEntry("claimed", ctx)` now returns true when the prior result is `{ ok: false }`. Decide from brief 13 whether that change is intended (the claimed race handling). If intended, update the test and say why in your final message. If not, fix src/crew/attempt.ts.
- Finish anything else from brief 13 that is not done yet (tests for record, pause, race).

Scope: src/, test/ only. Do not touch CI, sonar settings, or other tests beyond these two unless brief 13 requires it.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not weaken a check to make it pass.
