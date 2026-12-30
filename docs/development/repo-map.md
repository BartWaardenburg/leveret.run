# Repository map

Leveret is a pnpm monorepo for TypeScript (Cloudflare Workers and Effect UI) plus Swift packages and an Xcode project for iPhone and Apple Watch.

## Workspace layout

| Path | Ownership | Key constraints |
|---|---|---|
| `alchemy.run.ts` | Single Cloudflare stack entry point | Imports top-level app entry modules only |
| `apps/api/` | API Worker serving `LeveretApi`, the map tiles and glyphs from the `MapTiles` R2 bucket (`src/http/tileRoutes.ts`, `src/maps/`), the route snap and elevation through Valhalla or the direct router (`src/routing/`), the saved workouts, scheduled runs and plan generation for HTTP and MCP (`src/plan/`), the document of the race prediction (`src/prediction/`), the export and the purge of an account (`src/account/`), and the calendar day of a run (`src/time/`) | Alchemy imports allowed only in top-level `apps/api/src/*.ts` |
| `apps/web/` | Web Worker rendering Effect UI pages, the client bundle `client.js`, and the map entry `map.js` (`src/map.ts`, the only module that imports MapLibre) | Entry module provides the Router, `HttpClient`, and the Atom registry only; components provide domain layers; `client.js` holds no MapLibre code |
| `apps/ios/` | Xcode project (`Leveret` phone, `LeveretWatch`, widget and `LeveretTests` targets) | Generated from `apps/ios/project.yml`; not checked by TypeScript tools |
| `packages/contract/` | Effect schemas, `LeveretApi` `HttpApi`, `openapi.json`, and shared test vectors in `vectors/` | Zero I/O, no Node built-ins, no Workers runtime APIs |
| `packages/models/` | Pure training model functions | Zero imports (not even `effect`), zero I/O, deterministic |
| `packages/db/` | SQL migrations for the D1 accounts database | Pure SQL migration files |
| `packages/ingest/` | FIT, GPX and Strava archive parsers, the watch recording codec, the sample codec, and the ZIP reader and writer | Zero I/O, no Node built-ins in `src/` |
| `packages/tokens/` | Reed Rhythm design tokens as typed data, the Leveret Heath map style (`src/mapStyle.ts`), and the script that writes `generated/tokens.css`, `swift/LeveretCore/Sources/LeveretCore/DesignTokens.swift` and the phone map styles `leveret-map-style-light.json` and `leveret-map-style-dark.json` in `apps/ios/Leveret/Resources/` | No Node built-ins in `src/`; `pnpm tokens:check` fails when a written file is older than the tokens |
| `packages/ui/` | Pure chart geometry (`src/geometry/`), Effect UI views (`src/components/`), and shared geometry vectors in `vectors/` | No React, no Storybook, no Node built-ins in `src/`; the geometry emits no `NaN` |
| `packages/workouts/` | Workout compiler, ADR 0011 validation, workout templates (`src/catalogue/`), the rules that build a plan and suggest a workout (`src/generate/`), automatic names, planned totals, and shared 1 Hz step state machine | Zero I/O, no Node built-ins; step machine matches `swift/LeveretCore/Sources/LeveretCore/StepStateMachine.swift` |
| `swift/LeveretCore/` | Step state machine, recording writer, run journal, upload queue per account, phone and watch messages, route file ledger, prepared runs, route files and route follower of the watch | Foundation only; runs `swift test` on Linux |
| `swift/LeveretAPI/` | Swift types and client generated from `packages/contract/openapi.json` | Generated code is committed; `scripts/generate.sh --check` fails when it is older than the contract |
| `swift/LeveretDevice/` | Hardware protocols (workout session, power, location, haptics) with fakes | Tested on macOS with fake sources |
| `test/stack/` | The stack lane: the whole stack in local workerd, with a fake watch client | Run with `pnpm test:stack`; not part of `pnpm test` |
| `tooling/oxlint/` | Custom oxlint plugin (`leveret/no-throw`, `leveret/no-try-catch`, `leveret/internal-error-text`) and its tests | Loaded by root `vite.config.ts` |
| `tooling/fallow/` | Custom fallow architecture rule pack (`architecture.jsonc`) | Enforces zone and import boundaries |
| `tooling/env/` | `.env.schema` configuration contract and tests | Fails if any config variable is undeclared |
| `tooling/maps/` | Manual build and upload of the PMTiles archive and the glyph files of the `MapTiles` bucket | CI never runs it; records the build date and the attribution |
| `tooling/valhalla/` | Manual build, smoke test and registry upload of the Valhalla image of the Netherlands | CI never builds or pulls the image; records the spike 1 numbers |
| `tooling/content-check/` | Public-repository content scanner (Effect 4) | Blocks secrets, personal e-mails, numbered `workers.dev`, private data paths, and em-dashes |
| `scripts/` | Repository quality scripts and adapter generator | Node built-ins and Python stdlib only |
| `.agents/` | Canonical skills, reviewer agents, and path-scoped rules | Source of truth for `.claude/` and `.codex/` adapters |
| `docs/` | Durable architecture, decisions, and development guides | Indexed in `docs/README.md` |
| `design/logo-final/` | Approved Leveret logo assets | Private run data (`design/data/`, `design/study/`) is gitignored |

## Boundary rules

`.fallowrc.json` and `tooling/fallow/architecture.jsonc` enforce the import graph:

```text
alchemy.run.ts -> app-entry -> (api-code | web-code) -> packages -> (models | contract)
```

- `models` imports nothing.
- `contract` imports no internal workspace package and does no I/O.
- `packages` may import `models` and `contract`, never `apps/*`, Alchemy, or Workers runtime APIs.
- `api-code` and `web-code` (subfolders of `apps/api/` and `apps/web/`) never import Alchemy.
- `api-code` and `web-code` do not import each other. Only `apps/web/src/server.ts` imports the API Worker for the service binding.
- `tooling` stays isolated from application code.
