---
name: sweep
description: Audit the current Leveret session for missed work, incomplete verification, stale documentation, adapter drift, or cleanup before final completion.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Sweep

Run this sweep at the end of every objective without waiting for a prompt.

1. Re-read the full request, `.plans/<task>.md` (when present), the diff, and live pull request state.
2. Map every acceptance criterion to measured verification evidence.
3. Check for missed consumers across TypeScript and Swift:
   - `packages/contract/openapi.json` synced with `LeveretApi`;
   - `.env.schema` synced with configuration reads;
   - `.claude/` and `.codex/` adapters synced with `.agents/`;
   - `docs/README.md` and `scripts/knowledge-surfaces.json` synced with new or moved docs;
   - public-repo boundaries clean (`pnpm content:check`, `pnpm check:hidden-unicode`, `pnpm check:comment-quality`).
4. Re-run any stale or partial verification command.
5. Fix each in-scope omission now. After a merge, open a follow-up pull request and run it through `review` and `ship`.
6. Check each pull request of the objective with `gh pr view <url> --json state,mergeCommit`. Confirm that merged-commit CI is green.
7. Verify that branches, worktrees, and working trees are clean. When status is `DONE` and `.plans/<task>.md` has no open items, delete `.plans/<task>.md` and `.plans/<task>/`. Keep them for `BLOCKED` or `RUNNING`.
8. Record only durable lessons that stay true as paths change, alter future decisions, and are not already enforced. Prefer a type, lint rule, fallow boundary, or test over prose.
