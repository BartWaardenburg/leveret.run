import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { documentText } from "../src/Document.ts";
import { OPEN_DOCUMENT_SCHEMAS, PreparedRunSet } from "../src/PreparedRunV2.ts";

const OpenApiDocument = Schema.fromJsonString(
  Schema.Struct({
    components: Schema.Struct({
      schemas: Schema.Record(
        Schema.String,
        Schema.Struct({ additionalProperties: Schema.optional(Schema.Unknown) }),
      ),
    }),
  }),
);

const RawJson = Schema.fromJsonString(Schema.Unknown);
const RawDocument = Schema.fromJsonString(
  Schema.Struct({
    components: Schema.Struct({ schemas: Schema.Record(Schema.String, Schema.Unknown) }),
  }),
);

describe("the prepared run set", () => {
  it.effect("decodes the shared vector and encodes back to the same JSON", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const text = yield* fs.readFileString(
        path.join(import.meta.dirname, "..", "vectors", "prepared-run-set.json"),
      );
      const json = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text);
      const decoded = yield* Schema.decodeUnknownEffect(PreparedRunSet)(json);
      expect(Arr.map(decoded.runs, (run) => run.routeHash)).toEqual([
        decoded.routes[0]?.hash,
        undefined,
      ]);
      expect(yield* Schema.encodeUnknownEffect(PreparedRunSet)(decoded)).toEqual(json);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("has no null type, because the Swift generator skips such a property", () =>
    Effect.gen(function* () {
      const text = yield* documentText;
      const document = yield* Schema.decodeEffect(RawDocument)(text);
      for (const name of OPEN_DOCUMENT_SCHEMAS) {
        const schema = yield* Schema.encodeUnknownEffect(RawJson)(
          document.components.schemas[name],
        );
        expect(schema, name).toContain('"properties"');
        expect(schema, name).not.toContain('"null"');
      }
    }),
  );

  it.effect("is open for unknown fields in the OpenAPI document, and other documents are not", () =>
    Effect.gen(function* () {
      const document = yield* Schema.decodeEffect(OpenApiDocument)(yield* documentText);
      const { schemas } = document.components;
      for (const name of OPEN_DOCUMENT_SCHEMAS) {
        expect(schemas[name], name).toEqual({});
      }
      expect(schemas["PreparedRun"]?.additionalProperties).toBe(false);
      expect(schemas["PreparedStep"]?.additionalProperties).toBe(false);
    }),
  );
});
