# debt-crew

Debt Crew is a command-line program that runs overnight against a GitHub fork. It reads SonarQube issues, has a coding agent fix them one at a time in git worktrees, checks each fix with tests and SonarQube, and keeps a pull request open only for fixes that pass.

Status: under construction during the Night Shift hackathon
