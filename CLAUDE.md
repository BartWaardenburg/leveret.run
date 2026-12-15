# Leveret

A training tool for runners. The backend and the web application are TypeScript with Effect 4 and Alchemy on Cloudflare. The phone and the watch are Swift. See [PRODUCT.md](PRODUCT.md) and [docs/architecture/overview.md](docs/architecture/overview.md).

## Commands

Node 24.11.1 or later and pnpm 11.

```bash
pnpm install                  # Installs workspace dependencies and patches oxlint and tsrs with the Effect rules
pnpm check                    # vp check --deny-warnings: format, lint and tsrs type check
pnpm test                     # vp test: unit tests of each package
pnpm fallow                   # Dead code, duplication, complexity and boundary rules
pnpm api:contract             # Fails when packages/contract/openapi.json differs from the API definition
pnpm api:contract:write       # Writes packages/contract/openapi.json from the API definition
pnpm stack:dev                # varlock run -- alchemy dev with local state
tooling/dev-without-credentials.sh --stage <name>   # alchemy dev without Cloudflare credentials
```

`tsrs` is the type gate. `tsc` is not a gate.

Configuration follows `.env.schema` (Varlock). Add every new configuration variable to `.env.schema` in the same change: `tooling/env/test/contract.test.ts` fails otherwise.

## Folders

- `alchemy.run.ts`: the one stack. It imports the entry modules of the apps.
- `apps/api`: the API Worker. It serves the `LeveretApi` of `packages/contract`.
- `apps/web`: the web Worker. Effect UI pages, rendered on the server. It calls the API through a service binding.
- `apps/ios` and `swift/`: the Xcode project and the Swift packages. The TypeScript tools do not check them.
- `packages/contract`: Effect schemas, the `HttpApi` definition and `openapi.json`. No I/O.
- `packages/models`: pure functions of the training models. No imports, no I/O.
- `packages/db`: the SQL migrations of the D1 accounts database.
- `tooling/`: the oxlint plugin, the fallow rule pack, the configuration contract and the dev script.

Alchemy imports are allowed only in `alchemy.run.ts` and in the top-level modules of `apps/*/src`. A file in a subfolder of `apps/*/src`, in `packages/` or in `tooling/` does not import Alchemy. The zones in `.fallowrc.json` and the rules in `tooling/fallow/architecture.jsonc` enforce this.

Each package has its own `vite.config.ts`. The root `vite.config.ts` holds the lint and format rules for all packages.

## Conventions

- Errors are `Schema.TaggedError` with a namespaced tag, for example `@leveret/contract/ContractDrift`. Do not use `throw`, `try` or a plain `Error`. Fail in the Effect error channel.
- No `any`. No `as` cast. Explicit return types on exported functions. Arrow functions. Named exports only. A default export is allowed only where Alchemy, Vite+ or oxlint requires it.
- Pin exact versions. The catalog in `pnpm-workspace.yaml` holds the versions of `effect`, `alchemy` and `@alchemy.run/*`. They match isagentready: upgrade both projects together.
- Read installed library source in `node_modules`, for example `node_modules/effect/src/ui` for Effect UI and `node_modules/@alchemy.run/cloudflare/src`.
- A change of the API changes `packages/contract/openapi.json` in the same commit.
- An Effect UI component provides its own domain layers. An entry module provides only platform layers: the Router and the `HttpClient`.
- Conventional commits: `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`.
