# Brief 20: make the fixer attempt real fixes

Goal: stop the night fixer from refusing valid SonarQube issues, let the config set its reasoning effort, and stop the circuit breaker from tripping on honest "no change" answers.

Context:
- On the VM the fixer now runs on the ChatGPT provider profile (model gpt-6-luna). On a javascript:S8786 issue for the regex `\w+@`, it answered: no change, the regex looks fine, and it "did not run commands". SonarQube still flags it, so the item was rejected with TIRION_NO_CHANGE.
- Two such fast answers in a row tripped the circuit breaker (src/crew/steps.ts `trackLaunch` / `isFastFailure`), which is meant only for provider failures such as a usage limit.

Changes:
1. src/agents/fixer-prompt.ts, `## Limits` and a new `## Task` section:
   - State that the SonarQube finding is the target: the job is to change the code so SonarQube no longer reports this issue, while keeping behaviour the same. Do not argue the finding is a false positive.
   - For S8786-style regex findings, say a fix usually means removing the ambiguity (anchor the pattern, use a possessive-style rewrite with lookahead, bound the repetition, or split into simple string checks).
   - Keep "Do not run commands" and "Do not commit". Reword the last rule to: change nothing only if every rewrite would change behaviour, and then say which behaviour.
   - Update test/fixer-prompt.test.ts for the new text.
2. Config `tirion.reasoningEffort` (optional; one of low, medium, high, xhigh; default "high"). src/agents/tirion-runner.ts passes `--reasoning-effort <value>` on every fixer run. Validate it in src/config.ts and add it to debt-crew.config.example.json. Add a test.
3. Circuit breaker: count a run as a fast failure only if it is fast and low-usage AND Tirion's outcome status is not "completed". A completed run that made no change is an honest answer, not a provider failure. Update the guards tests.

Scope: src/, test/, debt-crew.config.example.json. Do not touch CI, sonar settings, or weaken any test.

Done when: `npm run build && npm run typecheck && npm run lint && npm test` all exit 0.

Stop and report if blocked.
