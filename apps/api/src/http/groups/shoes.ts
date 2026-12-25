/** Handlers for the `shoes` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { NotFoundError } from "@leveret/contract/Errors";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import { Shoe } from "@leveret/contract/Shoes";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { randomToken } from "../../auth/crypto.ts";
import type { ApiBackend } from "../backend.ts";
import { presentList } from "../documents.ts";
import { planConflict, requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `shoes` group. */
export const makeShoesHandlers = (
  backend: ApiBackend,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "shoes">, never, RequestDecoding | SessionAuth> =>
  HttpApiBuilder.group(LeveretApi, "shoes", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const shoes = yield* backend.listShoes(session.userId);
          const { items, unreadable } = presentList(shoes, Shoe, identity);
          return { version: RUN_DOCUMENT_VERSION, shoes: items, ...unreadable };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { id = yield* Effect.sync(() => `shoe_${randomToken(12)}`), ...input } = payload;
          const shoe = yield* backend
            .createShoe(session.userId, id, input)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          return {
            version: RUN_DOCUMENT_VERSION,
            shoe,
          };
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const shoe = yield* backend.updateShoe(session.userId, params.shoeId, payload);
          if (shoe === null) {
            return yield* new NotFoundError({ message: `Shoe ${params.shoeId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            shoe,
          };
        }),
      ),
  );
