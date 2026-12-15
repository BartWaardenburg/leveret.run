---
name: review
description: Perform Leveret's pre-merge review. Use after implementation or when asked to review a branch, pull request, or diff.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Review

This skill owns the full gate run and the reviewer pass of a change. `implement` runs focused checks, and `ship` handles landing. A small change skips the reviewer pass (see "Size of a change" in `AGENTS.md`), but it still runs the gates.

1. Read the plan file when it exists, else the request and pull request description. Read the complete diff against `origin/main`.
2. Run the full verification suite from `docs/development/quality-gates.md` (`pnpm verify:full`).
3. Apply the matching lenses from `docs/development/review-routing.md`. Start a separate reviewer agent when you built the change in this session and it changes runtime behavior, a public contract, a security boundary, or a training model. Give the reviewer the diff and primary source files, not your conclusion.
4. Check:
   - Effect 4 conventions (`Schema.TaggedError`, no `throw`, no `try`, no `any`, no `as` casts);
   - Alchemy boundary rules (only in `alchemy.run.ts` and top-level `apps/*/src`);
   - `packages/contract/openapi.json` parity when the API changed;
   - `.env.schema` parity when configuration changed;
   - generated adapters under `.claude/` and `.codex/` when `.agents/` changed;
   - public-repo hygiene (`pnpm content:check`, `pnpm check:hidden-unicode`, `pnpm check:comment-quality`).
5. Check each open item in the PR body against the three sections of `.github/PULL_REQUEST_TEMPLATE.md`. A defect or unfinished task hidden under "Possible follow-ups" or "Known limits" is a `BLOCK`.
6. Filter reviewer findings before acting:
   - trace the call site before accepting a bug claim;
   - drop style preferences and "a different design would also work";
   - verify the diff or command output that a reviewer cites;
   - record dismissed findings with a one-line reason.
7. Mark each accepted finding as `BLOCK` or not a block. A `BLOCK` stops the merge.
8. Fix every `BLOCK` finding and prove each fix with a command or test. Re-run `pnpm verify:full`. Start another reviewer only when the fix changed the design.
