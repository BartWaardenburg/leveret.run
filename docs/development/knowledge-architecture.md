# Knowledge architecture

Leveret separates durable knowledge, repeatable workflows, and generated runtime adapters. Every fact has one authored source.

## Ownership

| Surface | Canonical source | Consumers |
|---|---|---|
| Product and visual direction | `PRODUCT.md`, `DESIGN.md` | Humans, web UI, iOS/watchOS, review panels |
| Architecture and ADRs | `docs/architecture/` | Humans, Codex, Claude |
| Development procedures and routing | `docs/development/` | Humans, Codex, Claude |
| Maintainer workflows | `.agents/skills/` | Codex directly, generated `.claude/skills/` |
| Specialist reviewers | `.agents/agents/` | Generated `.claude/agents/` and `.codex/agents/` |
| Path-scoped rules | `.agents/rules/` | Generated `.claude/rules/` and review routing |
| Public API contract | `packages/contract/src/` | Generated `packages/contract/openapi.json`, API Worker, web, Swift |
| Configuration contract | `.env.schema` | Varlock, `tooling/env/test/contract.test.ts` |

The machine-readable manifest of tracked documentation and agent surfaces is [`scripts/knowledge-surfaces.json`](../../scripts/knowledge-surfaces.json).

## Layering

1. Root routers (`AGENTS.md`, `CLAUDE.md`) tell an agent where to start.
2. The [task context map](task-context-map.md) selects the smallest set of durable references for a task.
3. Canonical skills under `.agents/skills/` define repeatable workflows.
4. Generated adapters under `.claude/` and `.codex/` expose those workflows and reviewers without hand-maintained duplicates.
5. `pnpm check:knowledge-architecture` and CI reject broken links, unclassified docs, missing index entries, stale adapters, and machine-local paths.

## Public repository trust boundary

Leveret is a public repository. Private run exports (`design/data/`), local design studies (`design/study/`), personal e-mail addresses, 1Password secret references, numbered `workers.dev` subdomains, and local absolute paths must never enter tracked files or git history.

Two automated checks enforce this boundary:

- `pnpm content:check` (`tooling/content-check/`) scans tracked files (and optional commit ranges with `--history`) for secret references, personal e-mails, numbered `workers.dev` hosts, private data paths, symbolic links, and em-dashes.
- `pnpm check:knowledge-architecture` (`scripts/check-knowledge-architecture.mjs`) rejects local absolute paths, host-local state paths, and links to untracked or ignored directories in routers, docs, skills, agents, and rules.

## Adding or moving knowledge

Before adding a document:

1. Choose the canonical owner from the ownership table.
2. Add the document to `docs/README.md` and `scripts/knowledge-surfaces.json`.
3. Link it from the smallest relevant row in `docs/development/task-context-map.md`.
4. Run `pnpm check:knowledge-architecture` and `pnpm check:agent-adapters`.
