---
paths:
  - "packages/models/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Training models rules

- `packages/models/src` contains pure functions only. It imports no external packages (not even `effect` or `@leveret/*`) and performs zero I/O.
- Keep all functions deterministic from their inputs. Do not read wall clocks, random generators, or Node globals.
- State units explicitly in names or types (watts, seconds, meters, meters per second, beats per minute).
- Handle empty arrays, zero durations, and missing sensor channels without producing `NaN`, `Infinity`, or throwing.
- Back every formula change with unit tests in `packages/models/test/` and external oracle checks. Never commit private run data into git.
