---
paths:
  - "packages/contract/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Contract rules

- `packages/contract/src` holds Effect schemas and the `HttpApi` definition only. It performs zero I/O and imports no Node built-ins, Workers APIs, or Alchemy modules.
- Regenerate `packages/contract/openapi.json` with `pnpm api:contract:write` whenever `LeveretApi` or its schemas change, and verify with `pnpm api:contract`.
- Every document that crosses to Swift must include an explicit `version` field.
- Use `Schema.TaggedError` with a `@leveret/contract/<Name>` tag for every contract error.
- Keep shared test vectors in sync with `swift/LeveretCore`.
