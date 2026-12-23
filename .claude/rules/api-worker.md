---
paths:
  - "apps/api/**"
  - "packages/db/**"
  - "alchemy.run.ts"
  - ".env.schema"
---
<!-- Generated from .agents/rules. Do not edit. -->

# API Worker and backend rules

- Serve `LeveretApi` from `packages/contract`. Update `packages/contract/openapi.json` (`pnpm api:contract:write`) in the same commit as any API change.
- Import Alchemy only in `alchemy.run.ts` and top-level modules of `apps/api/src` (such as `apps/api/src/worker.ts`). Subfolders of `apps/api/src` must never import Alchemy.
- Declare every new environment variable in `.env.schema`. `tooling/env/test/contract.test.ts` fails otherwise.
- Scope every database query, Durable Object user store call, and R2 object key by the authenticated `user_id` from the session.
- Make every repeatable write (recording upload, ingest workflow, queue consumer) idempotent with a fixed identifier and a condition or content hash check.
- Read installed source in `node_modules/effect/src` and `node_modules/@alchemy.run/cloudflare/src` when verifying Effect 4 and Alchemy APIs.
- Turn a failure of a store, a bucket or a library into an `InternalError` with `orInternal` or `failInternal` (`apps/api/src/errors/internalError.ts`). Never put a raw error text in an answer, or a token, a position or run samples in a log line.
