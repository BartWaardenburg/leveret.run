---
name: leveret
description: Training tool for runners built with TypeScript, Effect 4, Alchemy, Effect UI, and Swift for iOS and watchOS.
agent-usage: Repository guide for Codex and other agents working on Leveret.
---

# Leveret agent guide

This file is the tracked, always-loaded router for coding agents. Keep it short. Durable architecture, validation, and review knowledge belongs under `docs/`, and repeatable workflows belong under `.agents/skills/`.

## Start here

1. Use [`docs/development/task-context-map.md`](docs/development/task-context-map.md) to load only the references required for the task.
2. Use [`docs/README.md`](docs/README.md) when the task context map has no row for the task.
3. Load the matching workflow from `.agents/skills/<name>/SKILL.md`.
4. Read installed library source in `node_modules` (such as `node_modules/effect/src/ui` and `node_modules/@alchemy.run/cloudflare/src`) for exact Effect 4 and Alchemy APIs.

The shared development references are:

- [`docs/development/repo-map.md`](docs/development/repo-map.md)
- [`docs/development/quality-gates.md`](docs/development/quality-gates.md)
- [`docs/development/review-routing.md`](docs/development/review-routing.md)
- [`docs/development/ai-tooling.md`](docs/development/ai-tooling.md)
- [`docs/development/knowledge-architecture.md`](docs/development/knowledge-architecture.md)

Do not rely on `.codex/skills`, sibling checkouts, private symlinks, or machine-local files. A fresh clone must contain everything required by these routes.

## Workflow

Leveret's native lifecycle is authoritative:

```text
implement -> panel-review -> review -> ship -> sweep
```

Run an objective from the maintainer through the full lifecycle in one pass. Do not stop after `implement`, and do not wait for a prompt to ship or sweep. Use `panel-review` only when the change has design or user-facing decisions.

### Size of a change

Some steps apply to every change: a branch, a pull request, the gates, green CI on the merged commit, a merge, and a clean tree. The plan file, `panel-review`, and the separate reviewer pass catch contract and design errors. A small change skips those three steps. A small change is one of these:

- a docs-only change;
- a config-only change;
- a mechanical change in one file, for example a rename or typo fix.

A change to runtime behavior, `packages/contract`, `packages/models`, a CI workflow, a skill, or more than one package is not small. State in the report which steps a small change skipped.

### Definition of done

An objective is done only when all of these are true:

- every pull request of the objective is merged to `main`, and the CI of the merged commit is complete and green (armed auto-merge is not enough);
- every needed follow-up found during the work is fixed, or has a linked GitHub issue (improvement ideas with no known need go under "Possible follow-ups" in the PR body);
- touched branches and worktrees are clean.

Use the tracked skills under `.agents/skills/`. Codex consumes `.agents/skills/` directly. Claude adapters under `.claude/` and Codex agents under `.codex/agents/` are generated and must pass `pnpm check:agent-adapters`.

Before editing, check the current branch and worktree. Other sessions may work in the same checkout. Keep changes narrowly scoped and never revert unrelated work.

## Architecture summary

Leveret covers three moments: prepare (web and phone), run (Apple Watch), and review (phone and web). See [`docs/architecture/overview.md`](docs/architecture/overview.md) and [`docs/development/repo-map.md`](docs/development/repo-map.md).

Core invariants:

- Errors are `Schema.TaggedError` values in the Effect error channel. Do not use `throw`, `try`, or plain `Error`.
- No `any`, no `as` casts, explicit return types on exported functions, arrow functions, named exports only (default exports only where Alchemy, Vite+, oxlint, or commitlint requires one).
- `tsrs` through `vp check` is the type gate. `tsc` is not a gate.
- Pin exact dependency versions. Keep `effect`, `alchemy`, and `@alchemy.run/*` aligned in the `pnpm-workspace.yaml` catalog.
- Alchemy imports are allowed only in `alchemy.run.ts` and top-level modules of `apps/*/src`.
- `packages/contract` and `packages/models` perform zero I/O. `packages/models` imports no packages.
- Any change to `LeveretApi` updates `packages/contract/openapi.json` (`pnpm api:contract:write`) in the same commit.
- An Effect UI component provides its own domain layers. An entry module provides only platform layers: the Router, `HttpClient`, and the Atom registry.
- Declare every new environment variable in `.env.schema`: `tooling/env/test/contract.test.ts` fails otherwise.
- `swift/LeveretCore` imports Foundation only so `swift test` runs on Linux.

## Validation

Run the smallest relevant checks first. The canonical repository commands are:

```bash
pnpm verify:fast
pnpm verify:full
```

See [`docs/development/quality-gates.md`](docs/development/quality-gates.md) for the underlying commands, focused checks, and hook parity. Codex does not execute Claude hooks automatically.

Boot an iOS or watchOS simulator only through `node scripts/sim-run.mjs`. It allows one booted simulator on the Mac and shuts it down after the run. See the "Simulators" section of [`apps/ios/README.md`](apps/ios/README.md).

Any bug fix needs a minimal reproduction that fails without the fix and a passing gate run after the fix. If a step cannot run, state that explicitly instead of presenting partial evidence as complete.

## Write for the reader

Write code comments, docs, commit messages, and PR text for a reader who did not see the session. Do not put the conversation, prompt, discarded attempts, or edit history into them. Describe the code as it is now. For a regression, state what breaks without the code. Never use em-dashes. `scripts/check-comment-quality.mjs` blocks narration, edit history, and em-dashes in CI and Claude edits.

## Git and public repository rules

- Leveret is a public repository under the Functional Source License (`LICENSE.md`).
- Never commit private run data (`design/data/`, `design/study/`), personal e-mail addresses, 1Password `op:` references, numbered `workers.dev` subdomains, or local absolute paths. `pnpm content:check` enforces this.
- Use conventional commit prefixes (`feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`, `ci:`, `perf:`) and matching branch prefixes.
- Sign commits (`git commit -S`). Use plain `git push`.
- Add no AI attribution or `Co-Authored-By` trailers.
- Verify `git status` and staged paths before committing.
