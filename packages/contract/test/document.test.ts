import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { documentText } from "../src/Document.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

describe("the OpenAPI document", () => {
  it.effect("has the health path with its answer", () =>
    Effect.gen(function* () {
      const document = yield* Effect.flatMap(documentText, decodeJson);
      expect(document).toMatchObject({
        info: { title: "Leveret API", version: "0.1.0" },
        paths: { "/health": { get: { operationId: "health.health" } } },
      });
    }),
  );
});
