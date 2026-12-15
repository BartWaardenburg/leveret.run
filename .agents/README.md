# Maintainer agent resources

`.agents/` is the client-neutral source of truth for Leveret's repository workflows, reviewer agents, and path-scoped rules.

## Skills

Canonical maintainer workflows live at:

```text
.agents/skills/<skill-name>/SKILL.md
```

Codex and other Agent Skills clients read this tree directly. Claude adapters under `.claude/skills/` are generated from it:

```bash
pnpm generate:agent-adapters
pnpm check:agent-adapters
```

Never edit generated Claude skill copies. Do not rely on `.codex/skills`, sibling checkouts, or machine-local symlinks for repository workflows.

Every skill must:

- use matching lowercase kebab-case directory and frontmatter names;
- include a trigger-oriented description;
- keep procedural instructions concise;
- route stable architecture and reference knowledge into indexed `docs/`;
- avoid private data and local absolute paths.

## Reviewer agents

Canonical reviewer agent definitions live at:

```text
.agents/agents/<agent-name>.md
```

The generator writes two adapters from each definition:

- a Claude agent at `.claude/agents/<agent-name>.md`;
- a Codex custom agent at `.codex/agents/<agent-name>.toml`.

Codex loads custom agents only from `.codex/agents/`. Run the generator the same way as for skills:

```bash
pnpm generate:agent-adapters
pnpm check:agent-adapters
```

Never edit generated Claude or Codex agent copies. `.agents/agents/_template.md` is a starting point for new agents and is not emitted as an adapter.

## Rules

Canonical path-scoped rules live at:

```text
.agents/rules/<rule-name>.md
```

The generator writes matching Claude path-scoped rules at `.claude/rules/<rule-name>.md`. Edit the canonical file under `.agents/rules/` and run `pnpm generate:agent-adapters`.

## Runtime-specific configuration

- `AGENTS.md` is the universal repository router.
- `CLAUDE.md` is the thin Claude adapter.
- `.claude/rules/` contains generated Claude path-scoped rules from `.agents/rules/`.

Runtime adapters may differ in format, but their observable review contract must remain equivalent and pass `pnpm check:knowledge-architecture`.
