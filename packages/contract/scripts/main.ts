/**
 * `pnpm api:contract`: fails when `packages/contract/openapi.json` differs
 * from the document of `LeveretApi`.
 * `pnpm api:contract:write`: writes the document to that file.
 *
 * The Swift client comes from the committed file, so a change of the API
 * must update the file in the same commit.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { DOCUMENT_FILE, documentText } from "../src/Document.ts";

class ContractDrift extends Schema.TaggedError<ContractDrift>()("@leveret/contract/ContractDrift", {
  file: Schema.String,
}) {}

const write = process.argv.includes("--write");

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(import.meta.dirname, "..", DOCUMENT_FILE);
  const produced = yield* documentText;
  if (write) {
    yield* fs.writeFileString(file, produced);
    yield* Console.log(`Wrote ${DOCUMENT_FILE}.`);
    return;
  }
  const committed = yield* fs.readFileString(file);
  if (committed !== produced) {
    yield* Console.error(
      `${DOCUMENT_FILE} differs from the API definition. Run pnpm api:contract:write and commit the file.`,
    );
    return yield* new ContractDrift({ file: DOCUMENT_FILE });
  }
  yield* Console.log(`${DOCUMENT_FILE} matches the API definition.`);
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
