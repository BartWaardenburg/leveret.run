# 0002: How TypeScript and Swift share types and logic

Status: proposed, 2026-12-15.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The backend is TypeScript with Effect. The watch application must be Swift (see 0004). The two sides must agree on the documents that go between them: the prepared run, the recorded run, the route and the workout.

Facts:

- JavaScriptCore does not exist on watchOS (verified, <https://developer.apple.com/documentation/javascriptcore>). The watch cannot run the TypeScript code.
- No source was found for WebAssembly on watchOS.
- Kotlin/Native builds for watchOS as a second-tier target, but it adds a third language (inferred, <https://kotlinlang.org/docs/native-target-support.html>).
- isagentready already writes an OpenAPI document from its `HttpApi` definition and checks it in CI (verified in `apps/api/contract`).

## Options

1. Write the types two times by hand.
2. One contract, two generated clients: Effect `Schema` to OpenAPI, then a Swift generator.
3. One logic library for all clients in a third language (Kotlin Multiplatform or Rust).
4. Run the server logic on the device in a script engine.

## Choice

Option 2 for the types, and a rule that keeps logic off the devices.

### Types

- `packages/contract` holds each document as an Effect `Schema` and the `HttpApi` definition.
- The API application writes `openapi.json` from it. CI compares it with the committed file.
- The Swift package `LeveretAPI` holds the client and the types that Apple's Swift OpenAPI Generator writes from that file. CI fails when the Swift code is older than the file.
- Each document has a `version` field.
- A request that does not decode gets a 400 with the body of `BadRequestError` on each endpoint. The message names the invalid part, for example `payload.date`.

### A document that can grow

The generated Swift types refuse an unknown field when a schema has `additionalProperties: false`. `openapi.json` sets that keyword on each object. One new field then breaks each installed watch build.

Spike D1-0 (measured, 2026-12-22) gave this result:

- `Schema.StructWithRest` with a rest of `Schema.Unknown` writes an `allOf` beside the properties. It does not write a plain open object.
- `OpenApi.Transform` on `LeveretApi` can remove the keyword from named schemas. The Swift types then ignore an unknown field. The watch needs no hand-written type.
- The Swift generator skips a property with a `null` type and gives only a warning. The property is then absent from the Swift type. The type refuses each answer that has this property.

The rules that follow:

- `OPEN_DOCUMENT_SCHEMAS` in `PreparedRunV2.ts` names the open schemas: `PreparedRunSet`, `PreparedRunV2`, `WatchRoute` and `WatchDisplaySettings`.
- A new document uses an absent key for an absent value, and never `null`.
- An older document keeps its `null` values, because the installed clients read them. `DocumentTransform.ts` writes them in a form that the Swift generator reads:
  - `anyOf: [X, null]` becomes `type: [X, "null"]`.
  - A nullable reference becomes an optional key. `openapi.json` then does not show that the value can be `null`.
- A generated Swift type leaves out a key without a value. A nullable key of a request is thus optional, and an absent key and `null` have the same result in a create request.
- In an update request, an absent key keeps the stored value and `null` clears it. A generated Swift request cannot clear a value.
- `packages/contract/vectors/api-answers.json` holds one full and one sparse answer of each endpoint. `apiAnswers.test.ts` compares them with the contract. `ApiAnswersVectorTests` decodes each one with its generated type. A new endpoint or key needs a change of this file.
- `PreparedStep` stays closed, because version 1 shares it. A new field in a step needs a new version.
- `PreparedRunSetVectorTests` decodes `prepared-run-set.json` with one extra key at each open level.

### Logic

The server is the only place for the models (see 0010). A device shows what the server computed.

The watch needs logic during a run, with no connection. To keep that logic small, the server compiles the run before it goes to the watch:

- The prepared run is a flat list of steps. Each step has its end condition (seconds, meters or a button), its target as absolute numbers (watts, or seconds per kilometer, or beats per minute), and its name.
- The server resolves each repeat, each percent of critical power and each route distance before the run goes to the watch.
- The watch then needs one small state machine: which step is active, how the runner does against the target, and how much is left.

### One behaviour, two languages

The step state machine exists in Swift (the watch) and in TypeScript (the review screen computes the same steps from the recording).

- `packages/contract/vectors/` holds test vectors: a prepared run, a list of samples, and the expected step events.
- The TypeScript tests and the Swift tests read the same files.
- A new rule of the state machine starts with a new vector.

## Why

- Generated types remove the largest source of errors between the two sides.
- The compiled run keeps the watch code small and keeps the watch free of the models. A change of a model needs no new watch build.
- Test vectors cost less than a third language, and they also prove the review screen against the watch.

## Rejected

- Option 3: one more language and build chain for a state machine of a few hundred lines (guess of size).
- Option 4: not possible on watchOS.

## Reversal

Easy for the generator. Hard for the document formats after the watch application ships: an old watch build can meet a new server. The `version` field and a rule "the server keeps two versions" limit this. The `Breaking API changes` step in CI fails on a breaking change that a pull request does not declare.

## Spike

Write the schema of the prepared run. Generate the Swift types. Decode one document on a watch simulator. Pass: no hand-written type between the server and the watch.
