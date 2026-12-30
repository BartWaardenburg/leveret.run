# Quality gates

Use this guide before reviews, commits, and pushes.

## Prerequisites

- Node.js 24.11.1 or later
- pnpm 11 (`pnpm@11.28.5`)
- Python 3 (for hidden-unicode scanning and Claude bash guard)

Run `pnpm install` in each fresh clone or worktree. `prepare` patches `oxlint` and `tsrs` with the Effect rules.

## Canonical commands

Run the smallest useful scope first:

```bash
pnpm verify:fast
pnpm verify:full
pnpm verify:ci
```

`pnpm verify:fast` runs:

1. `pnpm check` (`vp check --deny-warnings`: format, oxlint with Effect and Leveret rules, and `tsrs` type check)
2. `pnpm api:contract` (verifies `packages/contract/openapi.json` matches `LeveretApi`)
3. `pnpm tokens:check` (verifies the written token files and the two phone map styles match `packages/tokens/src`)
4. `pnpm check:agent-adapters` (verifies `.claude/` and `.codex/` match `.agents/`)
5. `pnpm check:knowledge-architecture` (verifies root routers, `docs/README.md`, `.agents/`, and fresh-clone rules)
6. `pnpm check:comment-quality` (scans tracked source files for narration, edit history, and em-dashes)
7. `pnpm check:hidden-unicode` (scans tracked text files for zero-width and bidi-override code points)
8. `pnpm content:check` (scans tracked files for 1Password references, personal e-mails, numbered `workers.dev` hosts, private data paths, em-dashes, and dot separators in UI source)

`pnpm verify:full` runs `pnpm verify:fast` plus:

1. `pnpm test` (`vp test`: unit tests across all workspace packages and `tooling/*`)
2. `pnpm test:scripts` (`node --test scripts/*.test.mjs`: unit tests for repository scripts)
3. `pnpm fallow` (dead code, duplication, complexity, and architecture boundaries)

`pnpm verify:ci` runs `pnpm verify:full` plus `pnpm test:stack`.

### What `verify:full` does not run

| Check | CI job | Local command |
| --- | --- | --- |
| Stack integration tests | `Stack tests` | `pnpm test:stack` (included in `pnpm verify:ci`) |
| Swift package tests and generator check | `Swift` | `swift test --package-path swift/LeveretCore`, `swift test --package-path swift/LeveretAPI`, `swift/LeveretAPI/scripts/generate.sh --check` |
| Phone app and `LeveretDevice` tests | `iOS`, `LeveretDevice` | `node scripts/sim-run.mjs` with `xcodebuild test`, `swift test --package-path swift/LeveretDevice` |
| Breaking API changes | `Checks` | `oasdiff breaking origin/main:packages/contract/openapi.json packages/contract/openapi.json --fail-on ERR --err-ignore packages/contract/breaking-changes.txt` |
| Workflow syntax and security lint | `Workflows` | `actionlint -config-file .github/actionlint.yaml .github/workflows/ci.yml`, `zizmor --config .github/zizmor.yml .github/workflows/` |

## Breaking API changes

The `Breaking API changes` step in the `Checks` CI job runs `oasdiff breaking` on `packages/contract/openapi.json`.

- On a pull request, the step compares `HEAD^1` (the base commit of the merge) against `HEAD`.
- On a push to `main`, the step compares `github.event.before` (or `HEAD^` when absent) against `HEAD`.
- The step fails on any `ERR`-level breaking change that is not declared in `packages/contract/breaking-changes.txt`.
- Adding an optional response property to a closed schema (`additionalProperties: false`) is reported as an error, because the generated Swift decoders reject unknown properties.

To declare an intended breaking change:

1. Run `oasdiff breaking --format singleline` to get the one-line output for each change.
2. Add a comment line (`# ...`) to `packages/contract/breaking-changes.txt` with the pull request number and the reason.
3. Below the comment, add one line with the HTTP method, path, and change description (`METHOD /path <description>`).
4. Delete the line when every supported app build includes the change. Do not comment it out, because `oasdiff` still matches commented lines.

To run the check on a local machine, install `oasdiff` from its GitHub release page and run:

```bash
git show origin/main:packages/contract/openapi.json > /tmp/base-openapi.json
oasdiff breaking /tmp/base-openapi.json packages/contract/openapi.json \
  --fail-on ERR --err-ignore packages/contract/breaking-changes.txt
```

## Focused commands

- `pnpm api:contract:write`: regenerate `packages/contract/openapi.json` after changing `LeveretApi`.
- `pnpm generate:agent-adapters`: regenerate `.claude/` and `.codex/` after changing `.agents/`.
- `pnpm tokens:write`: write the CSS and Swift token files and the two phone map styles in `apps/ios/Leveret/Resources/` after a change to a file in `packages/tokens/src`. Commit them with the change.
- `pnpm ui:vectors:write`: write the shared geometry vectors in `packages/ui/vectors/` after a deliberate change to the chart geometry. The Swift charts read the same files.
- `node scripts/sim-run.mjs status`: show the holder of the simulator lock and each booted simulator. `node scripts/sim-run.mjs stop` ends the run of the holder, or shuts down all simulators when no run holds the lock.
- `pnpm env:scan`: run `varlock scan` against `.env.schema`.
- `pnpm stack:dev`: start `alchemy dev` through Varlock with local state. The web Worker runs on `http://localhost:1338`, the origin of `WEBAUTHN_ORIGIN` in `.env.schema`. When that port is busy, Alchemy takes another port and the API refuses passkeys. Stop the process on the port, or set `WEBAUTHN_ORIGIN` to the printed web URL.
- `tooling/dev-without-credentials.sh --stage <name>`: run `alchemy dev` without Cloudflare credentials. It takes `WEBAUTHN_ORIGIN` from `.env.schema` when the environment does not set it.
- `swift test --package-path swift/LeveretCore`: run `LeveretCore` tests (Linux and macOS).
- `swift test --package-path swift/LeveretDevice`: run `LeveretDevice` fake-source tests (macOS).
- `swift test --package-path swift/LeveretAPI`: decode the shared vectors in `packages/contract/vectors` with the generated Swift types (Linux and macOS).
- `swift/LeveretAPI/scripts/generate.sh`: regenerate the Swift types and client after `pnpm api:contract:write`. Commit the result with `openapi.json`.
- `swift/LeveretAPI/scripts/generate.sh --check`: fail when the generated Swift code is older than `openapi.json`.
- `pnpm --filter @leveret/web exec vp test run test/clientBundle.test.ts`: build the browser bundles in memory and check the split: `client.js`, `map.js` and `maplibre-gl-worker.mjs`, with no MapLibre code in `client.js`.
- `tooling/maps/build-netherlands.sh <build-date> <out-dir>`: build the map archive and the glyph files by hand (`tooling/maps/README.md`). CI never runs it.
- `tooling/valhalla/build-graph.sh <tag>` and `tooling/valhalla/smoke.sh <base-url> [runs]`: build the Valhalla image by hand and time one leg and one height call (`tooling/valhalla/README.md`). CI never runs them. Check the scripts with `bash -n tooling/valhalla/*.sh`.

- The tests of the phone app. They need Xcode 27.3 and an iOS simulator, and they run the store against a fake server:

  ```bash
  node scripts/sim-run.mjs --device 'iPhone 17e' -- sh -c 'xcodebuild test \
    -project apps/ios/Leveret.xcodeproj -scheme Leveret -destination "platform=iOS Simulator,id=$LEVERET_SIM_UDID" \
    -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO > /tmp/leveret-xcode.log 2>&1'
  ```

  `scripts/sim-run.mjs` boots the simulator, runs the command, and shuts the simulator down. It allows one booted simulator on the Mac. The rules are in the "Simulators" section of `apps/ios/README.md`.

The `Swift` CI job runs the `LeveretCore` and `LeveretAPI` tests and the generator check on `ubuntu-latest` using the runner's preinstalled Swift toolchain, keyed into its build caches. It runs only when a file under `swift`, `packages/contract`, `.github/workflows/ci.yml`, or `scripts/sync-build-mtimes.mjs` changed.

The `iOS` and `LeveretDevice` CI jobs run the phone app tests and the `LeveretDevice` tests on the standard macOS runner `xcode-27`. They run only when a file under `apps/ios`, `swift`, `packages/contract/vectors`, `.github/workflows/ci.yml`, or `scripts/sync-build-mtimes.mjs` changed. The `CI gate` job accepts skipped `Swift` or iOS jobs only when their paths did not change.

## Size and duplication ceilings

`.fallowrc.json` sets ceilings for file size and code duplication:

- A new TypeScript file has at most 750 lines.
- Each file in `health.thresholdOverrides` has its line count of 2026-12-25 as its ceiling. The file cannot grow past that ceiling.
- A change that makes an overridden file smaller lowers its ceiling to the new line count in the same commit. When the file reaches 750 lines or less, remove its entry.
- The duplication limit is 1.0 % of the lines.
- Do not raise a ceiling. Split the file.

## Boundary coverage

`boundaries.coverage.requireAllFiles: true` in `.fallowrc.json` requires every analyzed source file to match a zone in `boundaries.zones`. `commitlint.config.mjs` is the only entry in `boundaries.coverage.allowUnmatched`.

## TypeScript and Effect conventions

- `tsrs` through `pnpm check` is the type gate. `tsc` is not a gate.
- Errors are `Schema.TaggedError` values in the Effect error channel. `tooling/oxlint/leveret.ts` rejects `throw` and `try`.
- The client gets the message of an `InternalError`. In `apps/api/src`, `tooling/oxlint/leveret.ts` accepts only a string literal there, for `new` and for `make`, and also after a renamed or a namespace import. `orInternal` and `failInternal` log the cause and give the neutral text.
- `vite.config.ts` rejects `any`, `as` type assertions, missing exported return types, non-arrow functions, and default exports outside allowed entry points.
- Never loosen a check (no `.skip`, no `.only`, no suppression comment without a justified reason, no lowered threshold).

## Store migrations

- A released entry of `USER_STORE_MIGRATIONS` never changes. `apps/api/test/storeMigrations.test.ts` pins a digest of each entry.
- A schema change is a new entry at the end of the list. It adds one line to the digest snapshot.
- Add a seed row to the upgrade test for each new table.

## Hook parity

Claude Code executes `.claude/settings.json` hooks automatically. Codex and terminal sessions do not execute Claude hooks, so mirror them manually before committing:

```bash
node scripts/check-comment-quality.mjs --working-tree
python3 scripts/scan-hidden-unicode.py --mode agent
pnpm verify:fast
```

## Test evidence

Every bug fix requires:

1. A minimal reproduction that fails without the fix.
2. A passing verification run after the fix.

Commit a new test when it guards a real regression or invariant. State explicitly when a check (such as macOS simulator tests on Linux) could not run.

## Unit tests and machine load

- A test renders a page through `webHandler` from `apps/web/test/support/render.ts`.
- A test does not assert wall-clock time. It asserts CPU time with `process.cpuUsage()`, or it counts work.
- `apps/api`, `apps/web`, `packages/ingest`, `packages/workouts`, and `packages/models` set `testTimeout: 30_000`. It catches a test that never ends.
