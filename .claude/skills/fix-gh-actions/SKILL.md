---
name: fix-gh-actions
description: Investigate and fix failing GitHub Actions checks for Leveret or its pull requests. Use when debugging CI failures, broken workflows, or failing checks.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Fix GitHub Actions

Use GitHub metadata, local repository inspection, and local reproduction.

1. Identify the failing workflow, job, and step (`gh run view <id> --log-failed`).
2. Classify the failure as flake, infra, or real before taking action.
3. Check whether the branch contains `origin/main` (`git merge-base --is-ancestor origin/main HEAD`). Rebase onto `origin/main` when the base is stale instead of retrying.
4. Retry a suspected flake one time (`gh run rerun <id> --failed`). Treat a second identical failure as a real defect.
5. Inspect the workflow file in `.github/workflows/`, the failing script, and the changed code.
6. Reproduce locally with the exact CI command (`pnpm check`, `pnpm test`, `pnpm fallow`, `pnpm api:contract`, `pnpm content:check`, `pnpm check:agent-adapters`, `pnpm check:knowledge-architecture`, `pnpm check:comment-quality`, `pnpm check:hidden-unicode`).
7. Fix the smallest root cause rather than weakening a gate.
8. Re-run `pnpm verify:full` and report residual risk.

When the fix touches `.github/workflows/`, apply the `ci-infra-reviewer` lens from `docs/development/review-routing.md`.
