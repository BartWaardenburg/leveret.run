---
name: ship
description: Land completed Leveret work after review, push signed commits, monitor merged-commit CI, and leave the checkout clean. Use when asked to ship, merge, or move approved work to main.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Ship

1. Search for a competing open pull request before merging (`gh pr list --state open --search "<key terms>"`). When another pull request makes the same change, do not merge yours. Report both to the maintainer with a recommendation.
2. Confirm that the branch and diff match the reviewed scope and that `git status` is clean.
3. Rebase onto `origin/main` when the branch conflicts with `main` or both change a generated file (`packages/contract/openapi.json`, `.claude/`, `.codex/`). After a rebase, re-run the affected gates (`pnpm verify:full`).
4. Verify that every commit is signed (`git commit -S`) with a conventional commit subject and no AI attribution.
5. Push the branch with plain `git push`. Verify that all generated artifacts and contract files are committed.
6. Arm squash auto-merge pinned to the reviewed head SHA:

   ```bash
   gh pr merge <number> --auto --squash --match-head-commit <reviewed sha> --subject "<type>: <summary> (#<number>)"
   ```

   When all required checks already passed, the command merges immediately. After any new reviewed push, run the command again with the new head SHA.
7. Monitor the merged commit on `main` until all required CI jobs pass (`gh run list --commit <merge sha>` and `gh run watch <run id> --exit-status`). Armed auto-merge is not complete.
8. Inspect the merged tree for conflict markers and generated drift (`git diff <reviewed head> <merge commit>`). Fix any silent conflict in a follow-up pull request.
9. Return the checkout to a clean state. Keep `.plans/<task>.md` until `sweep` removes it.
10. Run the `sweep` skill immediately. Do not end the turn before `sweep` finishes.
11. Start the final report with one status line:
    - `DONE`: every pull request is merged and merged-commit CI is green.
    - `BLOCKED: <owner>: <next action>`: work waits on a person or external system.
    - `RUNNING: <what>, expected <time>`: work continues asynchronously.
