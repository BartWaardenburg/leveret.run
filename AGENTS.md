# Repository guide

`CLAUDE.md` is the source of truth for the stack, the commands, the folder boundaries and the coding conventions. Read it before you make a change.

Short summary:

- Run `pnpm install`, then `pnpm check`, `pnpm test`, `pnpm fallow` and `pnpm api:contract` before each commit.
- `tsrs` is the type gate through `vp check`. `tsc` is not a gate.
- Errors are `Schema.TaggedError` values in the Effect error channel. Do not use `throw` or `try`.
- Alchemy imports are allowed only in `alchemy.run.ts` and in the top-level modules of `apps/*/src`.
- `packages/contract` and `packages/models` do no I/O.
- Read installed library source in `node_modules` for the Alchemy and Effect APIs, Effect UI included.
- Declare every new configuration variable in `.env.schema`: `tooling/env/test/contract.test.ts` fails otherwise.
- Write conventional commit messages.
