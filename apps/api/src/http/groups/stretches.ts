/** Handlers for the `stretches` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { NotFoundError } from "@leveret/contract/Errors";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import { PersonalStretch } from "@leveret/contract/Stretches";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { randomToken } from "../../auth/crypto.ts";
import type { ApiBackend } from "../backend.ts";
import { incompleteKey, presentList } from "../documents.ts";
import { planWriteFailure, requireFullSession } from "../handlerSupport.ts";
import { measureSource } from "../stretchSource.ts";

/** The handlers of the `stretches` group. */
export const makeStretchesHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "stretches">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "stretches", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const stretches = yield* backend.listStretches(session.userId);
          const { items, unreadable } = presentList(stretches, PersonalStretch, identity);
          return {
            version: RUN_DOCUMENT_VERSION,
            stretches: items,
            ...unreadable,
            ...incompleteKey(items, stretches.incompleteIds),
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { id = yield* Effect.sync(() => `stretch_${randomToken(12)}`), ...input } = payload;
          const measured =
            input.source === undefined
              ? null
              : yield* measureSource(backend, session.userId, input.source);
          const stretch = yield* backend
            .createStretch(session.userId, id, input, measured)
            .pipe(Effect.mapError(planWriteFailure));
          return {
            version: RUN_DOCUMENT_VERSION,
            stretch,
          };
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const stretch = yield* backend
            .updateStretch(session.userId, params.stretchId, payload)
            .pipe(Effect.mapError(planWriteFailure));
          return stretch === null
            ? yield* new NotFoundError({ message: `Stretch ${params.stretchId} not found.` })
            : { version: RUN_DOCUMENT_VERSION, stretch };
        }),
      )
      .handle("remove", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* backend
            .deleteStretch(session.userId, params.stretchId, query.baseChangeSeq)
            .pipe(Effect.mapError(planWriteFailure));
          return deleted === null
            ? yield* new NotFoundError({ message: `Stretch ${params.stretchId} not found.` })
            : {
                version: RUN_DOCUMENT_VERSION,
                deletedStretchId: deleted.deletedId,
                changeSeq: deleted.changeSeq,
              };
        }),
      ),
  );
