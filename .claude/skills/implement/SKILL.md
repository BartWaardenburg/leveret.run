---
name: implement
description: Research, implement, test, document, and review a Leveret feature, fix, refactor, or repository improvement. Use when asked to build or change Leveret.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Implement

Deliver the requested change through the native Leveret lifecycle.

1. Find the row for the task in `docs/development/task-context-map.md`.
2. Inspect the live branch, worktree, open pull requests, and `origin/main`.
   When an open pull request already makes the same change, do not open a competing one. Report its URL to the maintainer with a recommended next step.
3. Write the acceptance criteria and verification plan to the gitignored `.plans/<task>.md`. Put task logs and scratch files under `.plans/<task>/`. A small change skips the plan file (see "Size of a change" in `AGENTS.md`).
4. Resolve open decisions before editing. Sort each open question:
   - fact: the code, `docs/`, or `node_modules` holds the answer; look it up;
   - observable: a local run or test shows the answer; run it;
   - decision: scope, naming, contract, or trade-off; ask the maintainer in one round, with a recommended answer for each question.
5. For changes with user-facing design decisions, run `panel-review` before editing. A small change skips this step.
6. Create an implementation branch with a conventional prefix (`feat/`, `fix/`, `refactor/`, `chore/`, `docs/`, `test/`, `perf/`). Open a ready pull request early when coordinating across sessions.
7. Implement in architecture order:
   - update `packages/contract` and regenerate `packages/contract/openapi.json` (`pnpm api:contract:write`) when the API changes;
   - update `packages/models` with pure functions and tests for training model logic;
   - update `apps/api`, `apps/web`, `packages/db`, or `swift/` / `apps/ios` while respecting `.fallowrc.json` and `tooling/fallow/architecture.jsonc`;
   - declare every new environment variable in `.env.schema`;
   - for a bug fix, write a minimal reproduction that fails before the fix.
8. Run the focused checks for the touched area while you build (`pnpm check`, `pnpm test`, `pnpm fallow`, `pnpm api:contract`). The full gate run and reviewer pass belong to `review`.
9. Update the pull request with current verification evidence and the proof level of each claim.
10. Continue with `review`, then `ship`, then `sweep` in the same session. Stop only for a maintainer decision.

Preserve unrelated work. Never create process artifacts under committed `docs/`. Keep stable knowledge in indexed `docs/` and keep this skill procedural.
