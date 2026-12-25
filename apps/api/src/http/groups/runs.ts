/** Handlers for the `runs` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import { CurrentSession, type SessionAuth } from "@leveret/contract/Auth";
import { BadRequestError, ConflictError, NotFoundError } from "@leveret/contract/Errors";
import { RECORDING_FORMAT_VERSION } from "@leveret/contract/Recording";
import { RUN_DOCUMENT_VERSION, RunSummary } from "@leveret/contract/Runs";
import { encodeSampleColumns, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
import { extractRunBestEfforts } from "@leveret/models/bestEfforts";
import {
  sliceSampleColumns,
  summarizeRunColumns,
  trimRunSamples,
  validateTrimRange,
} from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { decodeBase64Bytes } from "../../auth/crypto.ts";
import { describeError, orInternal } from "../../errors/internalError.ts";
import { preparedRunsV1 } from "../../plan/prepared.ts";
import { refusedStart } from "../../time/localDate.ts";
import type { StoredRunMetricsUpdate } from "../../userStore/schema.ts";
import type { ApiBackend } from "../backend.ts";
import { idsKey, incompleteKey, presentList, toRunSummary } from "../documents.ts";
import {
  contextKeys,
  detailSteps,
  exportContentTypeForKey,
  lastHalves,
  pickRestoredSummary,
  planConflict,
  requireFullSession,
  requireRunDocument,
  sanitizeDispositionFilename,
  toContractColumns,
} from "../handlerSupport.ts";
import { readRunColumns } from "../runColumns.ts";
import { buildWatchRecordInput, enrichRunWeather, RECORDING_REFUSAL_TEXTS } from "../runIngest.ts";
import { removeUnusedFiles, uploadRun } from "../runUpload.ts";

/** The handlers of the `runs` group. */
export const makeRunsHandlers = (
  backend: ApiBackend,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "runs">, never, RequestDecoding | SessionAuth> =>
  HttpApiBuilder.group(LeveretApi, "runs", (group) =>
    group
      .handle("next", () =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const source = yield* backend.plan.getPreparedSource(session.userId, nowMs);
          return yield* preparedRunsV1(source);
        }),
      )
      .handle("uploadRecording", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const recordingBytes = yield* decodeBase64Bytes(payload.recordingBase64).pipe(
            Effect.mapError(
              () => new BadRequestError({ message: "The recording data is not base64." }),
            ),
          );
          const computedSha256 = yield* sha256Hex(recordingBytes).pipe(
            orInternal("run.uploadRecording"),
          );
          if (computedSha256 !== payload.sha256) {
            return yield* new BadRequestError({
              message: "Recording SHA-256 does not match the declared sha256.",
            });
          }

          const decoded = yield* decodeRecording(recordingBytes).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("A recording does not decode", {
                runId: params.runId,
                cause: describeError(error),
              }),
            ),
            Effect.mapError(
              ({ refusal }) =>
                new BadRequestError({ message: RECORDING_REFUSAL_TEXTS[refusal ?? "damage"] }),
            ),
          );
          if (decoded.header.runId !== params.runId) {
            return yield* new BadRequestError({
              message: "Recording header runId does not match the URL runId.",
            });
          }
          const refused = refusedStart(decoded.header.startedAt);
          if (refused !== null) {
            return yield* new BadRequestError({ message: refused });
          }

          const knownSha256 = yield* backend.getRecordingHash(session.userId, params.runId);
          if (knownSha256 !== null) {
            if (knownSha256 === computedSha256) {
              return {
                version: RECORDING_FORMAT_VERSION,
                runId: params.runId,
                sha256: computedSha256,
                deduplicated: true,
              };
            }
            return yield* new ConflictError({
              message: `Run ${params.runId} already exists with a different recording hash.`,
            });
          }

          const summarized = summarizeWatchRecording(decoded);
          const encodedSamples = yield* encodeSampleColumns(summarized.columns).pipe(
            orInternal("run.uploadRecording"),
          );

          const recorded = yield* uploadRun(
            backend,
            session.userId,
            params.runId,
            {
              original: { bytes: recordingBytes, sha256: computedSha256, extension: "lvrr" },
              samples: encodedSamples,
            },
            (keys) =>
              backend.recordWatchRecording(
                session.userId,
                buildWatchRecordInput(
                  params.runId,
                  decoded,
                  summarized,
                  keys.sampleObjectKey,
                  encodedSamples.sha256,
                  keys.originalObjectKey,
                  computedSha256,
                ),
              ),
            ({ status }) => status === "created",
          );
          if (recorded.status === "conflict") {
            return yield* new ConflictError({
              message: `Run ${params.runId} already exists with a different recording hash.`,
            });
          }
          if (recorded.status === "created") {
            yield* enrichRunWeather(
              backend,
              session.userId,
              recorded.runId,
              summarized.columns,
              summarized.startedAtMs,
            );
          }

          return {
            version: RECORDING_FORMAT_VERSION,
            runId: recorded.runId,
            sha256: recorded.sha256,
            deduplicated: recorded.status === "deduplicated",
          };
        }),
      )
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const runs = yield* backend.listRuns(session.userId);
          const { items, unreadable } = presentList(runs, RunSummary, toRunSummary);
          return {
            version: RUN_DOCUMENT_VERSION,
            runs: items,
            ...unreadable,
            ...incompleteKey(items, runs.incompleteIds),
          };
        }),
      )
      .handle("detail", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* requireRunDocument(backend, session.userId, params.runId);
          const { run } = source;
          const columns = yield* readRunColumns(backend, run);
          const hasTrim = run.trimStartSec !== null && run.trimEndSec !== null;
          const displayColumns = hasTrim
            ? toContractColumns(
                sliceSampleColumns(columns, {
                  startSec: run.trimStartSec,
                  endSec: run.trimEndSec,
                }),
              )
            : columns;
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(run),
            columns: displayColumns,
            stepResults: yield* detailSteps(backend, run),
            trim: hasTrim ? { startSec: run.trimStartSec, endSec: run.trimEndSec } : null,
            canRestore: hasTrim,
            ...contextKeys(source),
          };
        }),
      )
      .handle("comparison", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* backend.getRunComparison(session.userId, params.runId);
          if (source === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const halves = yield* lastHalves(backend, source);
          return {
            version: RUN_DOCUMENT_VERSION,
            runId: params.runId,
            sessions: source.sessions,
            ...(source.last === null
              ? {}
              : { last: { ...source.last, ...(halves === null ? {} : { halves }) } }),
            usual: source.usual,
          };
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          if (payload.isRace !== undefined && payload.raceMark !== undefined) {
            return yield* new BadRequestError({
              message: "Send isRace or raceMark, not both.",
            });
          }
          if (payload.shoeId !== undefined && payload.shoeId !== null) {
            const { items: shoes } = yield* backend.listShoes(session.userId);
            if (!Arr.some(shoes, (s) => s.id === payload.shoeId)) {
              return yield* new BadRequestError({
                message: `Shoe ${payload.shoeId} does not exist.`,
              });
            }
          }
          const updated = yield* backend
            .updateRun(session.userId, params.runId, payload)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated),
          };
        }),
      )
      .handle("remove", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* backend
            .trashRun(session.userId, params.runId, query.baseChangeSeq ?? null)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            deletedRunId: deleted.deletedId,
            changeSeq: deleted.changeSeq,
          };
        }),
      )
      .handle("deleteEffect", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const effect = yield* backend.getDeleteEffect(session.userId, params.runId, nowMs);
          return (
            effect ?? (yield* new NotFoundError({ message: `Run ${params.runId} not found.` }))
          );
        }),
      )
      .handle("trash", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { items, unreadableIds } = yield* backend.getRunTrash(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            runs: items,
            ...idsKey("unreadableIds", unreadableIds),
          };
        }),
      )
      .handle("restoreDeleted", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const restored = yield* backend
            .restoreDeletedRun(session.userId, params.runId, query.baseChangeSeq)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (restored === null) {
            return yield* new NotFoundError({
              message: `Run ${params.runId} is not in the trash.`,
            });
          }
          return { version: RUN_DOCUMENT_VERSION, run: toRunSummary(restored) };
        }),
      )
      .handle("purgeDeleted", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const { objectKeys, runIds } = yield* backend.dropExpiredRuns(session.userId, nowMs);
          yield* removeUnusedFiles(backend, session.userId, objectKeys);
          return { version: RUN_DOCUMENT_VERSION, purgedRunIds: runIds };
        }),
      )
      .handle("trim", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { run: existing } = yield* requireRunDocument(
            backend,
            session.userId,
            params.runId,
          );
          const originalColumns = yield* readRunColumns(backend, existing);
          const lastElapsed =
            originalColumns.elapsedSec.length > 0
              ? (originalColumns.elapsedSec[originalColumns.elapsedSec.length - 1] ?? 0)
              : 0;
          const originalDurationSec =
            existing.originalDurationSec ?? Math.max(existing.durationSec, lastElapsed);

          const validation = validateTrimRange(
            { startSec: payload.startSec, endSec: payload.endSec },
            originalDurationSec,
          );
          if (!validation.ok) {
            return yield* new BadRequestError({ message: validation.reason });
          }

          const trimmed = trimRunSamples(originalColumns, {
            startSec: validation.startSec,
            endSec: validation.endSec,
          });
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: existing.localDate,
            elapsedSec: trimmed.columns.elapsedSec,
            distanceM: trimmed.columns.distanceM,
            powerW: trimmed.columns.powerW,
            heartRateBpm: trimmed.columns.heartRateBpm,
          });

          const update: StoredRunMetricsUpdate = {
            durationSec: trimmed.durationSec,
            distanceM: trimmed.distanceM,
            averagePowerW: trimmed.averagePowerW,
            maxPowerW: trimmed.maxPowerW,
            averageHeartRateBpm: trimmed.averageHeartRateBpm,
            maxHeartRateBpm: trimmed.maxHeartRateBpm,
            averageSpeedMps: trimmed.averageSpeedMps,
            averageCadenceSpm: trimmed.averageCadenceSpm,
            elevationGainM: trimmed.elevationGainM,
            signature64: {
              paceSecPerKm: Arr.fromIterable(trimmed.signature64.paceSecPerKm),
              heartRateBpm: Arr.fromIterable(trimmed.signature64.heartRateBpm),
            },
            bestPowers: trimmed.bestPowers,
            bestEfforts,
            decouplingPct: trimmed.decouplingPct,
            efficiencyWPerBpm: trimmed.efficiencyWPerBpm,
            powerW: trimmed.columns.powerW,
            trimStartSec: validation.startSec,
            trimEndSec: validation.endSec,
            originalDurationSec,
          };
          const updated = yield* backend
            .updateRunMetrics(
              session.userId,
              existing.id,
              update,
              payload.baseChangeSeq ?? null,
              yield* Clock.currentTimeMillis,
            )
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated.run),
            columns: toContractColumns(trimmed.columns),
            stepResults: yield* detailSteps(backend, updated.run),
            trim: { startSec: validation.startSec, endSec: validation.endSec },
            canRestore: true,
            ...contextKeys(updated),
          };
        }),
      )
      .handle("restore", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* requireRunDocument(backend, session.userId, params.runId);
          const { run: existing } = source;
          const originalColumns = yield* readRunColumns(backend, existing);
          if (existing.trimStartSec === null && existing.trimEndSec === null) {
            return {
              version: RUN_DOCUMENT_VERSION,
              run: toRunSummary(existing),
              columns: originalColumns,
              stepResults: yield* detailSteps(backend, existing),
              trim: null,
              canRestore: false,
              ...contextKeys(source),
            };
          }
          const lastElapsed =
            originalColumns.elapsedSec.length > 0
              ? (originalColumns.elapsedSec[originalColumns.elapsedSec.length - 1] ?? 0)
              : 0;
          const originalDurationSec =
            existing.originalDurationSec ?? Math.max(existing.durationSec, lastElapsed);
          const restored = summarizeRunColumns(originalColumns, {
            durationSec: originalDurationSec,
          });
          const summary = pickRestoredSummary(existing.originalSummary, restored);
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: existing.localDate,
            elapsedSec: originalColumns.elapsedSec,
            distanceM: originalColumns.distanceM,
            powerW: originalColumns.powerW,
            heartRateBpm: originalColumns.heartRateBpm,
          });

          const update: StoredRunMetricsUpdate = {
            durationSec: summary.durationSec,
            distanceM: summary.distanceM,
            averagePowerW: summary.averagePowerW,
            maxPowerW: summary.maxPowerW,
            averageHeartRateBpm: summary.averageHeartRateBpm,
            maxHeartRateBpm: summary.maxHeartRateBpm,
            averageSpeedMps: summary.averageSpeedMps,
            averageCadenceSpm: summary.averageCadenceSpm,
            elevationGainM: summary.elevationGainM,
            signature64: {
              paceSecPerKm: Arr.fromIterable(restored.signature64.paceSecPerKm),
              heartRateBpm: Arr.fromIterable(restored.signature64.heartRateBpm),
            },
            bestPowers: restored.bestPowers,
            bestEfforts,
            decouplingPct: summary.decouplingPct,
            efficiencyWPerBpm: summary.efficiencyWPerBpm,
            powerW: originalColumns.powerW,
            trimStartSec: null,
            trimEndSec: null,
            originalDurationSec,
          };
          const updated = yield* backend
            .updateRunMetrics(
              session.userId,
              existing.id,
              update,
              query.baseChangeSeq ?? null,
              yield* Clock.currentTimeMillis,
            )
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated.run),
            columns: originalColumns,
            stepResults: yield* detailSteps(backend, updated.run),
            trim: null,
            canRestore: false,
            ...contextKeys(updated),
          };
        }),
      )
      .handle("export", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const originalBytes = yield* backend.getRunObject(existing.originalObjectKey);
          if (originalBytes === null) {
            return yield* new NotFoundError({
              message: `Original recording for run ${params.runId} not found.`,
            });
          }
          const contentType = exportContentTypeForKey(
            existing.originalObjectKey,
            existing.filename,
          );
          const safeFilename = sanitizeDispositionFilename(existing.filename);
          return HttpServerResponse.uint8Array(originalBytes, {
            headers: {
              "content-type": contentType,
              "content-disposition": `attachment; filename="${safeFilename}"`,
            },
          });
        }),
      ),
  );
