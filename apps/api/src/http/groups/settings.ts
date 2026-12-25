/** Handlers for the `settings` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { BadRequestError } from "@leveret/contract/Errors";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import type { ApiBackend } from "../backend.ts";
import { settingsInputProblem } from "../documents.ts";
import { planConflict, requireFullSession } from "../handlerSupport.ts";
import { saveSettings } from "../zoneFillLoads.ts";

/** The handlers of the `settings` group. */
export const makeSettingsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "settings">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "settings", (group) =>
    group
      .handle("get", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const settings = yield* backend.getSettings(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            settings,
          };
        }),
      )
      .handle("update", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const problem = settingsInputProblem(payload);
          if (problem !== null) {
            return yield* new BadRequestError({ message: problem });
          }
          const settings = yield* saveSettings(backend, session.userId, payload).pipe(
            Effect.catchTag("@leveret/api/PlanWriteError", planConflict),
          );
          return {
            version: RUN_DOCUMENT_VERSION,
            settings,
          };
        }),
      ),
  );
