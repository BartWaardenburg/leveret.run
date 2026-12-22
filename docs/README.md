# Leveret documentation

This file is the entry point for durable knowledge in the Leveret repository. Use the [task context map](development/task-context-map.md) to load only what a task needs.

## Product and design

- [Product](../PRODUCT.md): target user, three moments (prepare, run, review), brand commitments, and product principles.
- [Design](../DESIGN.md): Reed Rhythm visual style, run signature, workout strip, chart rules, comparison rules, and watch layout.

## Development foundations

- [Task context map](development/task-context-map.md): ordered reads by task.
- [Repository map](development/repo-map.md): packages, apps, Swift targets, and architecture boundaries.
- [Quality gates](development/quality-gates.md): canonical commands, verification suites, and hook parity.
- [Review routing](development/review-routing.md): specialist review lenses by changed path.
- [AI tooling](development/ai-tooling.md): canonical `.agents/` resources and generated Claude and Codex adapters.
- [Knowledge architecture](development/knowledge-architecture.md): ownership, trust boundaries, and fresh-clone guarantees.

## Architecture

- [Architecture overview](architecture/overview.md): system diagram, clients, backend services, data flow, and global rules.
- [Account export](architecture/account-export.md): endpoints, archives, and the tables that the export holds or leaves out.
- [Build plan](architecture/plan.md): vertical slices, pre-watch spikes, and risk checks.
- [Gaps](architecture/gaps.md): parts of Leveret not covered by the shared web stack.
- [Open questions](architecture/open-questions.md): unresolved decisions before later slices and subscriptions.
- [Grill log (2026-12-15)](architecture/grill-2026-12-15.md): recorded design review decisions.

## Architecture decision records

- [0001: Backend and web stack](architecture/decisions/0001-backend-and-web-stack.md)
- [0002: Shared contract and logic](architecture/decisions/0002-shared-contract-and-logic.md)
- [0003: Run sample storage](architecture/decisions/0003-run-sample-storage.md)
- [0004: Native clients](architecture/decisions/0004-native-clients.md)
- [0005: Watch recorder and sensors](architecture/decisions/0005-watch-recorder-and-sensors.md)
- [0006: Sync and offline](architecture/decisions/0006-sync-and-offline.md)
- [0007: Maps and routes](architecture/decisions/0007-maps-and-routes.md)
- [0008: Integrations](architecture/decisions/0008-integrations.md)
- [0009: Auth](architecture/decisions/0009-auth.md)
- [0010: Models](architecture/decisions/0010-models.md)
- [0011: Workouts catalogue and generation](architecture/decisions/0011-workouts-catalogue-and-generation.md)
- [0012: Notifications and background](architecture/decisions/0012-notifications-and-background.md)
- [0013: Design system](architecture/decisions/0013-design-system.md)
- [0014: Testing and CI](architecture/decisions/0014-testing-and-ci.md)
- [0015: Phone first](architecture/decisions/0015-phone-first.md)
- [0016: Web with Effect UI](architecture/decisions/0016-web-with-effect-ui.md)

## Placement rule

Store stable facts, architecture, and operating procedures under `docs/`. Store repeatable workflows, reviewer agents, and path-scoped rules under `.agents/`. Keep `AGENTS.md` and `CLAUDE.md` as compact routers. Workflow scratch state belongs in the gitignored `.plans/` directory.
