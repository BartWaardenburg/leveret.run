import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import answers from "../vectors/api-answers.json" with { type: "json" };
import { LeveretApi } from "../src/Api.ts";
import { documentText } from "../src/Document.ts";

/** Their answer is a file, and a file has no generated type. */
const FILE_ENDPOINTS = ["runs.export", "routes.pack", "account.exportFiles"];

const strict = { onExcessProperty: "error", errors: "all" } as const;

const stored: Readonly<Record<string, ReadonlyArray<unknown>>> = answers;

type AnswerSchema = Schema.Codec<unknown, unknown>;

const answerSchemas = (): Readonly<Record<string, AnswerSchema>> => {
  const schemas: Record<string, AnswerSchema> = {};
  HttpApi.reflect(LeveretApi, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, successes }) => {
      const success = successes.get(200);
      if (success !== undefined) {
        schemas[`${group.identifier}.${endpoint.identifier}`] = Schema.make<AnswerSchema>(
          success[0].ast,
        );
      }
    },
  });
  return schemas;
};

describe("the stored answers of the API", () => {
  it("has an answer of each endpoint that gives a document", () => {
    const names = Arr.filter(
      Rec.keys(answerSchemas()),
      (name) => !Arr.contains(FILE_ENDPOINTS, name),
    );
    expect(new Set(Rec.keys(stored))).toEqual(new Set(names));
  });

  it.effect("holds only answers that the API can give", () =>
    Effect.gen(function* () {
      const schemas = answerSchemas();
      const refused: Array<string> = [];
      for (const [name, documents] of Rec.toEntries(stored)) {
        const schema = schemas[name];
        if (schema === undefined) {
          refused.push(`${name}: no schema`);
          continue;
        }
        for (const document of documents) {
          yield* Schema.decodeUnknownEffect(
            schema,
            strict,
          )(document).pipe(
            Effect.catch((error) => Effect.sync(() => refused.push(`${name}: ${error.message}`))),
          );
        }
      }
      expect(refused).toEqual([]);
    }),
  );

  it.effect("shows no null member that the Swift generator skips", () =>
    Effect.gen(function* () {
      expect(yield* documentText).not.toContain('"type": "null"');
    }),
  );
});
