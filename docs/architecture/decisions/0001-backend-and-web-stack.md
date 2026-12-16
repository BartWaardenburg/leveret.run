# 0001: Backend and web stack

Status: proposed, 2026-12-15. [0015](0015-phone-first.md) changes the store of user data. [0016](0016-web-with-effect-ui.md) replaces TanStack Start with Effect UI.

Labels: "verified" is a fact that this work read in the source of isagentready or in an official document. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The owner wants the stack of isagentready where it fits. The old Leveret code (Next.js, tRPC, Drizzle, Neon, NextAuth, Upstash, Vercel) goes away.

The stack of isagentready, verified from its source on 2026-12-15:

| Part                 | Version or form                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Language and runtime | TypeScript, Node 24, pnpm 11 workspace with a version catalog                                                                     |
| Effect               | `effect` 4.2.0: `HttpApi`, `Schema`, `sql`, `workflow`                                                                            |
| Infrastructure       | Alchemy 2.0.0-beta.87 on Cloudflare: Workers, D1, R2, Durable Objects, Queues, Workflows, Containers, cron, Rate Limiting         |
| Web                  | TanStack Start 1.170 on a Worker, React 19, Tailwind CSS 4, Storybook 11                                                          |
| Gates                | Vite+ (`vp check`, `vp test`), oxlint with the Effect rules, `tsrs` as the type gate, fallow zones, a stack lane in local workerd |
| Configuration        | Varlock with `.env.schema` and 1Password                                                                                          |
| Contract             | The API Worker writes an OpenAPI document from its `HttpApi`. `oasdiff` compares it with a baseline in CI.                        |
| Conventions          | `Schema.TaggedError`, no `throw`, no `any`, no `as`, named exports                                                                |

## Fit, part by part

| Part                                                                           | Fit for Leveret | Note                                                                                                             |
| ------------------------------------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------- |
| Workers with Effect `HttpApi`                                                  | Good            | One API for the web, the phone and the watch. The OpenAPI document gives the Swift client (see 0002).            |
| D1                                                                             | Good for rows   | Runs, workouts, routes, goals and sessions are small relational data. Not for samples (see 0003).                |
| R2                                                                             | Good            | Run uploads, sample objects, map tiles, route packs.                                                             |
| Workflows                                                                      | Good            | Ingest of a run is a chain of steps that must be safe to repeat. The scan workflow of isagentready is the model. |
| Queues and cron                                                                | Good            | File imports, the daily fitness update.                                                                          |
| Durable Objects                                                                | Good            | Rate limits, the session of the route builder.                                                                   |
| Containers                                                                     | Fits one need   | Valhalla (see 0007). Start is slow after a deploy: isagentready measured about 3.5 minutes.                      |
| TanStack Start                                                                 | Good            | The web application sits behind a login. Server functions call the API through a service binding.                |
| The rule "no Effect in the browser bundle"                                     | Good            | Keep it. The browser code uses the generated types only.                                                         |
| Vite+, oxlint, `tsrs`, fallow                                                  | Good            | Take them unchanged. They do not check Swift (see 0014).                                                         |
| Varlock with 1Password                                                         | Good            | The old Leveret repository already uses it.                                                                      |
| The stack lane                                                                 | Good            | Add a fake watch client to it (see 0014).                                                                        |
| DaisyUI and the Phoenix parity tests of `packages/ui`                          | No fit          | These exist for the port from Elixir. Leveret has its own design system (see 0013).                              |
| Paraglide messages (`packages/i18n`)                                           | Not now         | The interface shows names, numbers and units. Add it when a second language is necessary.                        |
| The outbound transport library, the browser binding, the MCP and A2A endpoints | No fit          | Leveret calls no address that a user supplies.                                                                   |
| The public repository rules (content check, sign-off, AGPL)                    | Owner decision  | See open-questions.md.                                                                                           |

## What the stack does not have

isagentready has no user accounts. It has management tokens and e-mail links, but no passkeys, no sessions for a person and no native client. See gaps.md for the full list.

## Choice

Take the isagentready stack for the backend and the web application, with these changes:

1. No DaisyUI. Tailwind CSS 4 with the tokens of Leveret.
2. No translation package at the start.
3. One D1 database. Each table has a `user_id` column from the first migration.
4. The API contract is a package (`packages/contract`), not a folder of the API application. The web application, the tests and the Swift generator read it.

## Why

- The owner knows this stack and has its gates, its proof runs and its documents.
- Each backend need of Leveret maps to a part that isagentready already runs in production.
- One language on the server and the web keeps one set of gates.

## Risks

- Alchemy 2 is a beta. Release beta.88 lists many breaking changes (verified, <https://alchemy.run/blog/2026-12-01-beta-88/>). isagentready carries patches for Alchemy and TanStack Router (verified in `patches/`). Pin the versions of isagentready and upgrade both projects together.
- Effect 4 marks `HttpApi`, `workflow` and `sql` as unstable (verified in the lint configuration of isagentready).
- D1 runs one query at a time per database (verified). For one user this has no effect. At a few thousand users, move the heavy reads to stored values per run.
- A Worker has 128 MB of memory (verified). A file import must read one file at a time.

## Reversal

Hard for Cloudflare as the platform: D1, R2 and Durable Objects shape the data layer. Easy for the web framework: the pages use the API through one client.

## Verdict

The stack fits the backend and the web application well. It gives nothing for the phone and the watch, and those are the larger part of the risk of this product.
