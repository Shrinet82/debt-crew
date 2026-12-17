# Fix one SonarQube issue (Day 1 target check)

You are working in a git worktree of a fork of highlight.js.

## Issue

- Rule: `javascript:S6861` (CRITICAL, CODE_SMELL): "Mutable variables should
  not be exported".
- File: `src/languages/lib/java.js`, line 6.
- Message: "Exporting mutable 'var' binding, use 'const' instead."

## Rules

- Change only `src/languages/lib/java.js`. At most 80 changed lines.
- Do not change behaviour. The exported value must stay the same object.
- Do not run any command. Do not commit. Build and tests run after you finish.
- If the fix is not safe, change nothing and say why.

## Done when

The issue is fixed in the file, and you have written one sentence describing
the change.
