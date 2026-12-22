/**
 * The answer to a request that does not decode. Without this layer the server
 * sends a status of 400 with an empty body.
 */
import { RequestDecoding } from "@leveret/contract/Api";
import { BadRequestError } from "@leveret/contract/Errors";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Str from "effect/String";

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1();

const encodeBadRequest = Schema.encodeEffect(BadRequestError);

/** The parts of the request that are not valid, for example `payload.date`, without their values. */
const invalidParts = ({ cause, kind }: HttpApiSchemaError): ReadonlyArray<string> =>
  Arr.dedupe(
    Arr.map(issuesOf(cause.issue).issues, ({ path = [] }) =>
      Arr.join(
        [
          Str.toLowerCase(kind),
          ...Arr.map(path, (part) => String(typeof part === "object" ? part.key : part)),
        ],
        ".",
      ),
    ),
  );

/** Sends a `BadRequestError` for a bad request. A response that does not encode stays a 500. */
export const requestDecodingLayer: Layer.Layer<RequestDecoding> =
  HttpApiMiddleware.layerSchemaErrorTransform(RequestDecoding, (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.fail(error)
      : encodeBadRequest(
          new BadRequestError({
            message: `The request is not valid: ${Arr.join(invalidParts(error), ", ")}.`,
          }),
        ).pipe(
          Effect.flatMap((body) => HttpServerResponse.json(body, { status: 400 })),
          Effect.orDie,
        ),
  );
