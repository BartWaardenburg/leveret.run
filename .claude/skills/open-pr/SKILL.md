---
name: open-pr
description: Prepare local Leveret changes for review with a signed conventional commit, push, and ready pull request. Use when publishing work or turning local changes into a reviewable branch.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Open a pull request

Leveret pull requests are ready for review. Open a draft only when the maintainer asks for a draft.

1. Review `git status` and `git diff` to confirm the scope.
2. Run the smallest relevant gates (`pnpm verify:fast` or `pnpm verify:full`). Note any check that you did not run.
3. Confirm the branch name uses a conventional prefix: `feat/<slug>`, `fix/<slug>`, `refactor/<slug>`, `chore/<slug>`, `docs/<slug>`, `test/<slug>`, or `perf/<slug>`.
4. Commit signed (`git commit -S`) with a conventional commit message and no AI attribution.
5. Push the branch with plain `git push`.
6. Write the PR body using `.github/PULL_REQUEST_TEMPLATE.md`:
   - summarize what changed and why;
   - list exact verification commands and results under Test plan;
   - separate needed follow-ups (linked issues) from optional ideas ("Possible follow-ups") and design limits ("Known limits").
7. Open a ready PR with a conventional title (`gh pr create --title "<type>: <summary>" --body-file <file>`).
