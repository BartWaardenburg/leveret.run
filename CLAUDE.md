# Leveret repository adapter for Claude

@AGENTS.md
@docs/README.md

`AGENTS.md` is the repository contract for every agent host. It holds the lifecycle, definition of done, architecture invariants, and public-repository rules. `docs/README.md` is the documentation index. Use `docs/development/task-context-map.md` to pick the references for a task.

Claude-specific facts:

- `.claude/skills/`, `.claude/agents/`, and `.claude/rules/` are generated from `.agents/skills/`, `.agents/agents/`, and `.agents/rules/`. Edit the canonical file under `.agents/`, then run `pnpm generate:agent-adapters`.
- `.claude/rules/` holds short path-scoped constraints that load when Claude touches a matching path.
- `.claude/settings.json` runs the PreToolUse bash guard, comment-quality guard, SessionStart hidden-unicode scan, and Stop comment-quality check.

Key commands:

```bash
pnpm install                       # Install workspace dependencies and patch oxlint and tsrs
pnpm verify:fast                   # Fast local checks: check, contract, adapters, knowledge, comments, unicode, content
pnpm verify:full                   # Full gate suite including unit tests, script tests, and fallow
pnpm api:contract:write            # Regenerate packages/contract/openapi.json from LeveretApi
pnpm generate:agent-adapters       # Regenerate .claude/ and .codex/ adapters from .agents/
pnpm stack:dev                     # varlock run -- alchemy dev with local state
```
