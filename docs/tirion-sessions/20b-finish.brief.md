# Brief 20b: finish brief 20

Goal: finish brief 20 (fixer push). An earlier session was stopped partway; its edits are still in the working tree.

Context:
- Read docs/tirion-sessions/20-fixer-push.brief.md again. All its changes and its "done when" apply.
- Read `git diff` and `git status` to see what is already done. Keep what is correct; finish the rest, including tests.

Scope: as in brief 20.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked. Do not weaken a check to make it pass.
