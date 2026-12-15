# Review routing

Apply the review lenses that match the changed paths. Each lens file under `.agents/agents/` defines concrete checks and blocking criteria.

## Path routing

| Changed area | Primary review lens | Lens files |
|---|---|---|
| `apps/api/**`, `packages/db/**`, `alchemy.run.ts`, `.env.schema` | Effect 4 error channel, Alchemy boundaries, tenant scoping, idempotent writes | `.agents/agents/effect-backend-reviewer.md`, `.agents/rules/api-worker.md` |
| `apps/web/**` | Effect UI layer ownership, SSR/hydration, `DESIGN.md` fidelity, test host coverage | `.agents/agents/effect-ui-reviewer.md`, `.agents/rules/web-effect-ui.md` |
| `packages/contract/**` | OpenAPI parity, zero I/O, document `version` fields, Swift wire compatibility | `.agents/agents/contract-reviewer.md`, `.agents/rules/contract.md` |
| `packages/models/**` | Zero imports, zero I/O, numerical edge cases, units, external oracle tests | `.agents/agents/models-reviewer.md`, `.agents/rules/models.md` |
| `swift/LeveretCore/**`, `swift/LeveretDevice/**`, `apps/ios/**` | Linux portability of `LeveretCore`, Swift safety, offline watch recording, protocol fakes | `.agents/agents/swift-watch-reviewer.md`, `.agents/rules/swift-core.md`, `.agents/rules/ios-watch.md` |
| `.github/**`, `scripts/**`, `tooling/**`, `.fallowrc.json`, `vite.config.ts`, `package.json` | Action SHA pinning, least privilege, gate integrity, public-repo safety | `.agents/agents/ci-infra-reviewer.md`, `.agents/rules/code-quality.md` |
| `AGENTS.md`, `CLAUDE.md`, `docs/**`, `.agents/**` | Canonical ownership, fresh-clone portability, adapter parity, no private paths | [Knowledge architecture](knowledge-architecture.md), [AI tooling](ai-tooling.md) |
| User-facing screens, watch flows, or product plans | Runner ergonomics, glanceability, like-for-like comparison, data-first presentation | `.agents/agents/user-panel.md`, [PRODUCT.md](../../PRODUCT.md), [DESIGN.md](../../DESIGN.md) |

## Review priorities

1. Correctness, data integrity, and watch recording safety (never lose a run).
2. Tenant isolation and public-repository privacy boundaries.
3. Contract stability between TypeScript server, web app, and Swift clients.
4. Architecture boundaries enforced by `.fallowrc.json` and `tooling/fallow/architecture.jsonc`.
5. Effect 4 and Swift error-handling discipline.
6. Documentation, OpenAPI, `.env.schema`, and generated adapter parity.

## Findings

Mark each accepted finding as `BLOCK` or not a block. A `BLOCK` stops the merge. Report findings first with file paths and line numbers. Verification output counts as evidence only when the command covers the claimed requirement.
