/** Handlers for the `records` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import type { ApiBackend } from "../backend.ts";
import { idsKey } from "../documents.ts";
import { requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `records` group. */
export const makeRecordsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "records">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "records", (group) =>
    group.handle("list", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const nowMs = yield* Clock.currentTimeMillis;
        const report = yield* backend.getRecords(session.userId, nowMs);
        return {
          version: RUN_DOCUMENT_VERSION,
          year: report.year,
          distances: Arr.fromIterable(report.distances),
          ...idsKey("unreadableIds", report.unreadableIds),
          changeSeq: report.changeSeq,
        };
      }),
    ),
  );
