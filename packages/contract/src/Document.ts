/**
 * The OpenAPI document of `LeveretApi` and the file that holds it.
 */
import * as Effect from "effect/Effect";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { LeveretApi } from "./Api.ts";

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** The contract file, relative to the package folder. */
export const DOCUMENT_FILE = "openapi.json";

/** The OpenAPI document as the text of `openapi.json`, with a final new line. */
export const documentText: Effect.Effect<string, Schema.SchemaError> = Effect.map(
  encodeJson(OpenApi.fromApi(LeveretApi)),
  (text) => `${text}\n`,
);
