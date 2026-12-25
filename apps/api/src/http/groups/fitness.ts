/** Handlers for the `fitness` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import type { ApiBackend } from "../backend.ts";
import { idsKey } from "../documents.ts";
import { requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `fitness` group. */
export const makeFitnessHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "fitness">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "fitness", (group) =>
    group.handle("report", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const report = yield* backend.getFitnessReport(session.userId);
        return {
          version: RUN_DOCUMENT_VERSION,
          latestCpWatts: report.latestCpWatts,
          ...(report.latestWPrimeJoules === null
            ? {}
            : { latestWPrimeJoules: report.latestWPrimeJoules }),
          ...(report.powerSource === null ? {} : { powerSource: report.powerSource }),
          series: Arr.fromIterable(report.series),
          cpHistory: Arr.fromIterable(report.cpHistory),
          ...idsKey("unreadableIds", report.unreadableIds),
          ...idsKey("unreadableCpIds", report.unreadableCpIds),
          changeSeq: report.changeSeq,
        };
      }),
    ),
  );
