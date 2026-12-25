/** Handlers for the `imports` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { BadRequestError } from "@leveret/contract/Errors";
import { RUN_DOCUMENT_VERSION, type StravaImportResult } from "@leveret/contract/Runs";
import { parseFitBuffer } from "@leveret/ingest/FitParser";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { decodeBase64Bytes } from "../../auth/crypto.ts";
import { refusedStart } from "../../time/localDate.ts";
import type { ApiBackend } from "../backend.ts";
import { requireFullSession } from "../handlerSupport.ts";
import { importStravaActivity, ingestParsedRun, type KnownRun } from "../runIngest.ts";

/** The handlers of the `imports` group. */
export const makeImportsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "imports">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "imports", (group) =>
    group
      .handle("importStrava", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { items: runs } = yield* backend.listRuns(session.userId);
          const known: Array<KnownRun> = Arr.map(runs, (run) => ({
            id: run.id,
            sourceId: run.sourceId,
            startedAtMs: run.startedAt,
            durationSec: run.durationSec,
          }));
          const results = yield* Effect.forEach(payload.activities, (activity) =>
            importStravaActivity(backend, session.userId, activity, known),
          );
          const count = (statuses: ReadonlyArray<StravaImportResult["status"]>): number =>
            Arr.filter(results, (item) => Arr.contains(statuses, item.status)).length;
          return {
            version: RUN_DOCUMENT_VERSION,
            imported: count(["imported"]),
            skipped: count(["duplicate", "skipped"]),
            failed: count(["failed"]),
            results,
          };
        }),
      )
      .handle("importFit", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const fitBytes = yield* decodeBase64Bytes(payload.fitBase64).pipe(
            Effect.mapError(() => new BadRequestError({ message: "The file data is not base64." })),
          );
          const parsed = yield* parseFitBuffer(fitBytes).pipe(
            Effect.mapError((error) => new BadRequestError({ message: error.message })),
          );

          const refused = refusedStart(parsed.startedAtMs);
          if (refused !== null) {
            return yield* new BadRequestError({ message: refused });
          }

          const stored = yield* ingestParsedRun(
            backend,
            session.userId,
            parsed,
            { bytes: fitBytes, extension: "fit" },
            {
              filename: payload.filename,
              strydCpWatts: payload.strydCpWatts ?? null,
              timeZone: payload.timeZone ?? null,
            },
          );

          return {
            version: RUN_DOCUMENT_VERSION,
            runId: stored.runId,
            deduplicated: stored.deduplicated,
            changeSeq: stored.changeSeq,
          };
        }),
      ),
  );
