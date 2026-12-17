# Project rules

- Use `/usr/bin/node` and `/usr/bin/npm`.
- TypeScript strict, ESM, small pure functions where possible, each with vitest tests. Keep coverage on new code at 80% or more.
- Never commit secrets, tokens or `.env`. Never weaken the SonarQube quality gate, `.sonarcloud.properties` exclusions, CI or lint rules to make a check pass. Fix the code instead.
- Never edit a test you did not write in the same task to make it pass.
- Do not add comments or text naming the tools or models used to write the code.
- The SQLite ledger is the only record of progress; steps must be safe to repeat.
