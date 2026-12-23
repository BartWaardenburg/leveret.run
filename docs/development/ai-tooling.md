# AI tooling

Leveret supports multiple coding-agent hosts through one canonical knowledge model.

## Canonical layers

- `AGENTS.md`: compact universal repository router.
- `CLAUDE.md`: thin Claude adapter importing `AGENTS.md` and `docs/README.md`.
- `docs/`: durable, host-neutral architecture and development knowledge.
- `.agents/skills/<name>/SKILL.md`: canonical maintainer workflows.
- `.agents/agents/<name>.md`: canonical specialist reviewer definitions (`_template.md` is not emitted).
- `.agents/rules/<name>.md`: canonical path-scoped rules.
- `.claude/skills/<name>/SKILL.md`: generated Claude skill adapters.
- `.claude/agents/<name>.md`: generated Claude reviewer adapters.
- `.claude/rules/<name>.md`: generated Claude path-scoped rules.
- `.codex/agents/<name>.toml`: generated Codex custom reviewer agents.

Codex reads `.agents/skills/` directly and loads custom agents from `.codex/agents/*.toml`. Claude loads skills, agents, and rules from `.claude/`. There is no `.codex/skills` tree and no dependency on sibling checkouts.

## Adapter contract

Run:

```bash
pnpm generate:agent-adapters
pnpm check:agent-adapters
```

`scripts/generate-agent-adapters.mjs` owns all generated files under `.claude/skills/`, `.claude/agents/`, `.claude/rules/`, and `.codex/agents/` and marks each file as generated. Edit only the canonical `.agents/` source, regenerate, and commit both trees. CI runs `pnpm check:agent-adapters` and rejects drift.

For stale generated files under `.claude/` or `.codex/` whose canonical source was removed, Git tracked status controls cleanup. Tracked stale files are reported and removed on regenerate. Untracked local files are reported and left untouched.

## Claude hooks

`.claude/settings.json` configures three hook lifecycles:

- `PreToolUse` on `Bash`: runs `.claude/hooks/pre-bash-guard.py` to block global `wrangler` (prefer Alchemy commands), to block a direct simulator boot (`simctl boot` and an `xcodebuild` test action outside `scripts/sim-run.mjs`), and to require output redirection on noisy commands such as `xcodebuild`.
- `PreToolUse` on `Edit|Write|MultiEdit`: runs `scripts/check-comment-quality.mjs --claude-pre-tool` to block narration comments, edit-history comments, and em-dashes.
- `SessionStart`: runs `scripts/scan-hidden-unicode.py --mode agent` to warn on suspicious shell-exec shapes in untracked agent files and flag hidden unicode code points.
- `Stop`: runs `scripts/check-comment-quality.mjs --working-tree --claude-hook` to catch narration, edit-history, or em-dash regressions in the working tree.

## Fresh-clone contract

A clean checkout provides both root routers, every indexed document, all canonical `.agents/` resources, all generated adapters, and all non-mutating check commands. Agent discovery must never depend on gitignored paths, local symlinks, or machine-local directories.
