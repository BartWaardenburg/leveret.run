# Task context map

Read the rows in order for the task at hand. Skip the listed surfaces unless the change reaches them. For a large document, search for the needed section instead of reading the whole file.

| Task | Read in order | Skip by default |
|---|---|---|
| Understand the codebase | [Repository map](repo-map.md), [architecture overview](../architecture/overview.md), [PRODUCT.md](../../PRODUCT.md) | Individual ADRs unless relevant |
| Implement a feature or fix | `.agents/skills/implement/SKILL.md`, [repository map](repo-map.md), matching `.agents/rules/`, [quality gates](quality-gates.md) | Unchanged client surfaces |
| Change API routes, D1, or Durable Object user store | [Repository map](repo-map.md), `.agents/rules/api-worker.md`, [0001](../architecture/decisions/0001-backend-and-web-stack.md), [0015](../architecture/decisions/0015-phone-first.md), [review routing](review-routing.md) | Watch and web UI docs |
| Change API contract or schemas | `.agents/rules/contract.md`, [0002](../architecture/decisions/0002-shared-contract-and-logic.md), `packages/contract/src/Api.ts`, [review routing](review-routing.md) | Web styling and watch views |
| Change training models | `.agents/rules/models.md`, [0010](../architecture/decisions/0010-models.md), `packages/models/src/`, [review routing](review-routing.md) | Backend wiring and UI |
| Change web Effect UI pages or styles | [DESIGN.md](../../DESIGN.md), `.agents/rules/web-effect-ui.md`, [0016](../architecture/decisions/0016-web-with-effect-ui.md), [0013](../architecture/decisions/0013-design-system.md), [review routing](review-routing.md) | Swift packages and D1 migrations |
| Change Swift core logic (`swift/LeveretCore`) | `.agents/rules/swift-core.md`, [0002](../architecture/decisions/0002-shared-contract-and-logic.md), [0014](../architecture/decisions/0014-testing-and-ci.md), [review routing](review-routing.md) | Web UI and Alchemy stack |
| Change iOS or watchOS apps (`apps/ios`, `swift/LeveretDevice`) | [DESIGN.md](../../DESIGN.md), `.agents/rules/ios-watch.md`, [0005](../architecture/decisions/0005-watch-recorder-and-sensors.md), [0015](../architecture/decisions/0015-phone-first.md), [review routing](review-routing.md) | Web UI and training models |
| Change configuration or `.env.schema` | `.env.schema`, `tooling/env/src/Contract.ts`, `tooling/env/test/contract.test.ts` | Unchanged packages |
| Change CI, fallow rules, or content check | [Quality gates](quality-gates.md), `.github/workflows/ci.yml`, `.fallowrc.json`, `tooling/fallow/architecture.jsonc`, [review routing](review-routing.md) | Product UI and Swift |
| Change docs, skills, agents, or rules | [Knowledge architecture](knowledge-architecture.md), [AI tooling](ai-tooling.md), [quality gates](quality-gates.md) | Application internals |
| Review a change or open a PR | `.agents/skills/review/SKILL.md`, [review routing](review-routing.md), [quality gates](quality-gates.md) | Unrelated specialist lenses |
