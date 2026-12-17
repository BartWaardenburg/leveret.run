/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and `SessionAuth` middleware.
 */
import { ACCOUNT_DOCUMENT_VERSION } from "@leveret/contract/Account";
import { LeveretApi } from "@leveret/contract/Api";
import { CurrentSession, SessionAuth, SessionCookieSecurity } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  Unauthorized,
} from "@leveret/contract/Errors";
import { PLAN_DOCUMENT_VERSION } from "@leveret/contract/Plan";
import { PREPARED_RUN_VERSION } from "@leveret/contract/PreparedRun";
import { RECORDING_FORMAT_VERSION } from "@leveret/contract/Recording";
import {
  RUN_DOCUMENT_VERSION,
  type RunSampleColumnsDocument,
  type RunSummary,
} from "@leveret/contract/Runs";
import { decodeSampleColumns, encodeSampleColumns, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { parseFitBuffer } from "@leveret/ingest/FitParser";
import { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
import { extractRunBestEfforts } from "@leveret/models/bestEfforts";
import { computeSteadyEfficiency } from "@leveret/models/efficiency";
import {
  type RunTrimSampleColumns,
  sliceSampleColumns,
  summarizeRunColumns,
  trimRunSamples,
  validateTrimRange,
} from "@leveret/models/Trim";
import { THRESHOLD_5X4M_WORKOUT } from "@leveret/workouts/Catalogue";
import { compileWorkout } from "@leveret/workouts/Compiler";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { decodeBase64Bytes, randomToken, sha256HexString } from "../auth/crypto.ts";
import type { PasskeyAuthService } from "../auth/service.ts";
import type {
  DeleteEntityResult,
  OriginalRunSummary,
  RecordRunInput,
  RecordRunResult,
  RecordWatchRecordingResult,
  StoredAccountDeletionState,
  StoredCreateRouteInput,
  StoredCreateShoeInput,
  StoredCreateStretchInput,
  StoredFitnessReport,
  StoredPlan,
  StoredPutPlanInput,
  StoredRecordsReport,
  StoredRoute,
  StoredRun,
  StoredRunMetricsUpdate,
  StoredRunPatch,
  StoredSettings,
  StoredShoe,
  StoredStretch,
  StoredUpdateSettingsInput,
  StoredUpdateShoeInput,
} from "../userStore/schema.ts";

/** Cloud-agnostic backend capabilities injected by `worker.ts` or tests. */
export interface ApiBackend {
  readonly auth: PasskeyAuthService;
  readonly putRunObjectCreateOnly: (
    key: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Effect.Effect<void, InternalError>;
  readonly getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>;
  readonly deleteRunObject: (key: string) => Effect.Effect<void, InternalError>;
  readonly recordRun: (
    userId: string,
    input: RecordRunInput,
  ) => Effect.Effect<RecordRunResult, InternalError>;
  readonly recordWatchRecording: (
    userId: string,
    input: RecordRunInput,
  ) => Effect.Effect<RecordWatchRecordingResult, InternalError>;
  readonly listRuns: (userId: string) => Effect.Effect<ReadonlyArray<StoredRun>, InternalError>;
  readonly getRun: (
    userId: string,
    runId: string,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  readonly updateRun: (
    userId: string,
    runId: string,
    patch: StoredRunPatch,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  readonly deleteRun: (
    userId: string,
    runId: string,
  ) => Effect.Effect<DeleteEntityResult | null, InternalError>;
  readonly getFitnessReport: (userId: string) => Effect.Effect<StoredFitnessReport, InternalError>;
  readonly getRecords: (
    userId: string,
    year: number,
  ) => Effect.Effect<StoredRecordsReport, InternalError>;
  readonly listShoes: (userId: string) => Effect.Effect<ReadonlyArray<StoredShoe>, InternalError>;
  readonly createShoe: (
    userId: string,
    id: string,
    input: StoredCreateShoeInput,
  ) => Effect.Effect<StoredShoe, InternalError>;
  readonly updateShoe: (
    userId: string,
    shoeId: string,
    patch: StoredUpdateShoeInput,
  ) => Effect.Effect<StoredShoe | null, InternalError>;
  readonly listRoutes: (userId: string) => Effect.Effect<ReadonlyArray<StoredRoute>, InternalError>;
  readonly createRoute: (
    userId: string,
    id: string,
    input: StoredCreateRouteInput,
  ) => Effect.Effect<StoredRoute, InternalError>;
  readonly deleteRoute: (
    userId: string,
    routeId: string,
  ) => Effect.Effect<DeleteEntityResult | null, InternalError>;
  readonly listStretches: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<StoredStretch>, InternalError>;
  readonly createStretch: (
    userId: string,
    id: string,
    input: StoredCreateStretchInput,
  ) => Effect.Effect<StoredStretch, InternalError>;
  readonly getSettings: (userId: string) => Effect.Effect<StoredSettings, InternalError>;
  readonly updateSettings: (
    userId: string,
    patch: StoredUpdateSettingsInput,
  ) => Effect.Effect<StoredSettings, InternalError>;
  readonly applyRunMetricsUpdate: (
    userId: string,
    runId: string,
    update: StoredRunMetricsUpdate,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  readonly getPlan: (userId: string) => Effect.Effect<StoredPlan | null, InternalError>;
  readonly putPlan: (
    userId: string,
    input: StoredPutPlanInput,
    nowMs: number,
  ) => Effect.Effect<StoredPlan, InternalError>;
  readonly getAccountDeletion: (
    userId: string,
  ) => Effect.Effect<StoredAccountDeletionState, InternalError>;
  readonly setAccountDeletion: (
    userId: string,
    scheduledForMs: number | null,
    nowMs: number,
  ) => Effect.Effect<StoredAccountDeletionState, InternalError>;
}

const DELETION_GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000;

const toIsoDateTime = (epochMs: number): string => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const toContractColumns = (columns: RunTrimSampleColumns): RunSampleColumnsDocument => ({
  elapsedSec: Arr.fromIterable(columns.elapsedSec),
  powerW: Arr.fromIterable(columns.powerW),
  heartRateBpm: Arr.fromIterable(columns.heartRateBpm),
  speedMps: Arr.fromIterable(columns.speedMps),
  cadenceSpm: Arr.fromIterable(columns.cadenceSpm),
  altitudeM: Arr.fromIterable(columns.altitudeM),
  distanceM: Arr.fromIterable(columns.distanceM),
  lat: Arr.fromIterable(columns.lat),
  lon: Arr.fromIterable(columns.lon),
  ...(columns.formPowerW === undefined ? {} : { formPowerW: Arr.fromIterable(columns.formPowerW) }),
  ...(columns.legSpringStiffness === undefined
    ? {}
    : { legSpringStiffness: Arr.fromIterable(columns.legSpringStiffness) }),
  ...(columns.airPowerW === undefined ? {} : { airPowerW: Arr.fromIterable(columns.airPowerW) }),
  ...(columns.temperatureC === undefined
    ? {}
    : { temperatureC: Arr.fromIterable(columns.temperatureC) }),
});

const exportContentTypeForKey = (objectKey: string, filename: string): string => {
  const lower = Str.toLowerCase(objectKey.length > 0 ? objectKey : filename);
  if (Str.endsWith(".fit")(lower)) {
    return "application/vnd.ant.fit";
  }
  if (Str.endsWith(".json")(lower)) {
    return "application/json";
  }
  return "application/octet-stream";
};

const pickRestoredSummary = (
  saved: OriginalRunSummary | null,
  fallback: OriginalRunSummary,
): OriginalRunSummary => saved ?? fallback;

const sanitizeDispositionFilename = (filename: string): string => {
  const cleaned = Str.replace(/[^A-Za-z0-9._-]/gu, "_")(Str.trim(filename));
  return cleaned.length > 0 ? cleaned : "run.fit";
};

const requireFullSession = Effect.filterOrFail(
  CurrentSession,
  (session) => session.scope === "full",
  () =>
    new ForbiddenError({
      message: "Watch-scoped credentials cannot access this endpoint.",
    }),
);

const toRunSummary = (run: StoredRun): RunSummary => ({
  id: run.id,
  sourceId: run.sourceId,
  filename: run.filename,
  startedAt: run.startedAt,
  durationSec: run.durationSec,
  distanceM: run.distanceM,
  averagePowerW: run.averagePowerW,
  maxPowerW: run.maxPowerW,
  averageHeartRateBpm: run.averageHeartRateBpm,
  maxHeartRateBpm: run.maxHeartRateBpm,
  averageSpeedMps: run.averageSpeedMps,
  averageCadenceSpm: run.averageCadenceSpm,
  elevationGainM: run.elevationGainM,
  strydCpWatts: run.strydCpWatts,
  load: run.load,
  ...(run.family === null ? {} : { family: run.family }),
  ...(run.title === null ? {} : { title: run.title }),
  ...(run.shoeId === null ? {} : { shoeId: run.shoeId }),
  ...(run.effort === null ? {} : { effort: run.effort }),
  ...(run.note === null ? {} : { note: run.note }),
  ...(run.surface === null ? {} : { surface: run.surface }),
  ...(run.decouplingPct === null ? {} : { decouplingPct: run.decouplingPct }),
  ...(run.efficiencyWPerBpm === null ? {} : { efficiencyWPerBpm: run.efficiencyWPerBpm }),
  signature64: {
    paceSecPerKm: Arr.fromIterable(run.signature64.paceSecPerKm),
    heartRateBpm: Arr.fromIterable(run.signature64.heartRateBpm),
  },
  bestPowers: Arr.map(run.bestPowers, (bp) => ({
    durationSec: bp.durationSec,
    watts: bp.watts,
  })),
  changeSeq: run.changeSeq,
});

const makeSessionAuthLayer = (auth: PasskeyAuthService): Layer.Layer<SessionAuth> =>
  Layer.succeed(SessionAuth, {
    cookie: (httpEffect, { credential }) =>
      Effect.provideServiceEffect(
        httpEffect,
        CurrentSession,
        auth.verifySessionToken(Redacted.value(credential)),
      ),
    bearer: (httpEffect, { credential }) =>
      Effect.provideServiceEffect(
        httpEffect,
        CurrentSession,
        auth.verifySessionToken(Redacted.value(credential)),
      ),
  });

const extractClientKey = (headers: Readonly<Record<string, string | undefined>>): string => {
  const cfIp = headers["cf-connecting-ip"];
  if (cfIp !== undefined && Str.trim(cfIp).length > 0) {
    return Str.trim(cfIp);
  }
  const forwarded = headers["x-forwarded-for"];
  if (forwarded !== undefined && Str.trim(forwarded).length > 0) {
    const first = Str.trim(Str.split(",")(forwarded)[0] ?? "");
    if (first.length > 0) {
      return first;
    }
  }
  return "local";
};

const buildWatchRecordInput = (
  runId: string,
  decoded: ReturnType<typeof decodeRecording> extends Effect.Effect<infer A, infer _E, infer _R>
    ? A
    : never,
  summarized: ReturnType<typeof summarizeWatchRecording>,
  sampleObjectKey: string,
  sampleSha256: string,
  originalObjectKey: string,
  originalSha256: string,
): RecordRunInput => {
  const watchRunDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(summarized.startedAtMs));
  const bestEfforts = extractRunBestEfforts({
    runId,
    date: watchRunDate,
    elapsedSec: summarized.columns.elapsedSec,
    distanceM: summarized.columns.distanceM,
    powerW: summarized.columns.powerW,
    heartRateBpm: summarized.columns.heartRateBpm,
  });
  const steady = computeSteadyEfficiency(
    summarized.columns.powerW,
    summarized.columns.heartRateBpm,
  );
  return {
    id: runId,
    sourceId: summarized.sourceId,
    filename: summarized.filename,
    startedAt: summarized.startedAtMs,
    durationSec: summarized.durationSec,
    distanceM: summarized.distanceM,
    averagePowerW: summarized.averagePowerW,
    maxPowerW: summarized.maxPowerW,
    averageHeartRateBpm: summarized.averageHeartRateBpm,
    maxHeartRateBpm: summarized.maxHeartRateBpm,
    averageSpeedMps: summarized.averageSpeedMps,
    averageCadenceSpm: summarized.averageCadenceSpm,
    elevationGainM: summarized.elevationGainM,
    strydCpWatts: null,
    signature64: summarized.signature64,
    bestPowers: summarized.bestPowers,
    bestEfforts,
    decouplingPct: steady?.decouplingPct ?? null,
    efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
    stepResults: summarized.stepResults,
    ...(decoded.header.family === undefined ? {} : { family: decoded.header.family }),
    powerW: summarized.columns.powerW,
    sampleObjectKey,
    sampleSha256,
    originalObjectKey,
    originalSha256,
  };
};

const healthHandlers = HttpApiBuilder.group(LeveretApi, "health", (group) =>
  group.handle("health", () => Effect.succeed({ status: "ok" as const })),
);

/** Builds the complete `LeveretApi` router layer wired to `backend`. */
export const makeApiRoutes = (
  backend: ApiBackend,
): Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> => {
  const sessionAuthLayer = makeSessionAuthLayer(backend.auth);

  const authHandlers = HttpApiBuilder.group(LeveretApi, "auth", (group) =>
    group
      .handle("registerOptions", ({ payload }) => backend.auth.beginRegister(payload.deviceLabel))
      .handle("registerVerify", ({ payload }) =>
        Effect.gen(function* () {
          const result = yield* backend.auth.completeRegister({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* HttpApiBuilder.securitySetCookie(SessionCookieSecurity, result.sessionToken, {
            httpOnly: true,
            secure: backend.auth.secureCookie,
            sameSite: "lax",
            path: "/",
            maxAge: 30 * 24 * 60 * 60,
          });
          return result;
        }),
      )
      .handle("loginOptions", () => backend.auth.beginLogin)
      .handle("loginVerify", ({ payload }) =>
        Effect.gen(function* () {
          const result = yield* backend.auth.completeLogin({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* HttpApiBuilder.securitySetCookie(SessionCookieSecurity, result.sessionToken, {
            httpOnly: true,
            secure: backend.auth.secureCookie,
            sameSite: "lax",
            path: "/",
            maxAge: 30 * 24 * 60 * 60,
          });
          return result;
        }),
      )
      .handle("session", () =>
        Effect.map(requireFullSession, (session) => ({
          userId: session.userId,
          deviceId: session.deviceId,
          expiresAt: session.expiresAt,
        })),
      )
      .handle("logout", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          yield* backend.auth.logoutSession(session.tokenHash, session.userId);
          yield* HttpApiBuilder.securitySetCookie(SessionCookieSecurity, "", {
            httpOnly: true,
            secure: backend.auth.secureCookie,
            sameSite: "lax",
            path: "/",
            maxAge: 0,
          });
          return { ok: true as const };
        }),
      )
      .handle("watchCode", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = extractClientKey(request.headers);
          return yield* backend.auth.createWatchCode(payload.deviceLabel, clientKey);
        }),
      )
      .handle("watchClaim", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = extractClientKey(request.headers);
          return yield* backend.auth.claimWatchCode({
            userId: session.userId,
            code: payload.code,
            deviceLabel: payload.deviceLabel,
            clientKey,
          });
        }),
      )
      .handle("watchPoll", ({ payload }) =>
        backend.auth.pollWatchCode({
          code: payload.code,
          pollSecret: payload.pollSecret,
        }),
      ),
  );

  const importsHandlers = HttpApiBuilder.group(LeveretApi, "imports", (group) =>
    group.handle("importFit", ({ payload }) =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const fitBytes = yield* decodeBase64Bytes(payload.fitBase64).pipe(
          Effect.mapError(
            (error) => new BadRequestError({ message: `Invalid fitBase64: ${error.message}` }),
          ),
        );
        const parsed = yield* parseFitBuffer(fitBytes).pipe(
          Effect.mapError(
            (error) => new BadRequestError({ message: `Invalid FIT file: ${error.message}` }),
          ),
        );

        const originalSha256 = yield* sha256Hex(fitBytes).pipe(
          Effect.mapError((error) => new InternalError({ message: error.message })),
        );
        const encoded = yield* encodeSampleColumns(parsed.columns).pipe(
          Effect.mapError((error) => new InternalError({ message: error.message })),
        );
        const sourceHash = yield* sha256HexString(parsed.sourceId).pipe(
          Effect.mapError((error) => new InternalError({ message: error.message })),
        );
        const runId = `run_${Str.slice(0, 16)(sourceHash)}`;
        const originalObjectKey = `${session.userId}/runs/${runId}/${originalSha256}.fit`;
        const sampleObjectKey = `${session.userId}/runs/${runId}/${encoded.sha256}.bin`;

        yield* backend.putRunObjectCreateOnly(
          originalObjectKey,
          fitBytes,
          "application/octet-stream",
        );
        yield* backend.putRunObjectCreateOnly(
          sampleObjectKey,
          encoded.bytes,
          "application/octet-stream",
        );

        const runDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(parsed.startedAtMs));
        const bestEfforts = extractRunBestEfforts({
          runId,
          date: runDate,
          elapsedSec: parsed.columns.elapsedSec,
          distanceM: parsed.columns.distanceM,
          powerW: parsed.columns.powerW,
          heartRateBpm: parsed.columns.heartRateBpm,
        });
        const steady = computeSteadyEfficiency(parsed.columns.powerW, parsed.columns.heartRateBpm);

        const stored = yield* backend.recordRun(session.userId, {
          id: runId,
          sourceId: parsed.sourceId,
          filename: payload.filename,
          startedAt: parsed.startedAtMs,
          durationSec: parsed.durationSec,
          distanceM: parsed.distanceM,
          averagePowerW: parsed.averagePowerW,
          maxPowerW: parsed.maxPowerW,
          averageHeartRateBpm: parsed.averageHeartRateBpm,
          maxHeartRateBpm: parsed.maxHeartRateBpm,
          averageSpeedMps: parsed.averageSpeedMps,
          averageCadenceSpm: parsed.averageCadenceSpm,
          elevationGainM: parsed.elevationGainM,
          strydCpWatts: payload.strydCpWatts ?? null,
          signature64: parsed.signature64,
          bestPowers: parsed.bestPowers,
          bestEfforts,
          decouplingPct: steady?.decouplingPct ?? null,
          efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
          powerW: parsed.columns.powerW,
          sampleObjectKey,
          sampleSha256: encoded.sha256,
          originalObjectKey,
          originalSha256,
        });

        return {
          version: RUN_DOCUMENT_VERSION,
          runId: stored.runId,
          deduplicated: stored.deduplicated,
          changeSeq: stored.changeSeq,
        };
      }),
    ),
  );

  const runsHandlers = HttpApiBuilder.group(LeveretApi, "runs", (group) =>
    group
      .handle("next", () =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const fitness = yield* backend.getFitnessReport(session.userId);
          if (fitness.latestCpWatts === null || fitness.latestCpWatts <= 0) {
            return { version: PREPARED_RUN_VERSION, runs: [] };
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const today = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(nowMs));
          const compiled = yield* compileWorkout(THRESHOLD_5X4M_WORKOUT, {
            cpWatts: fitness.latestCpWatts,
            runId: `${THRESHOLD_5X4M_WORKOUT.id}-${today}`,
            scheduledAt: today,
          }).pipe(Effect.mapError((error) => new InternalError({ message: error.message })));
          return { version: PREPARED_RUN_VERSION, runs: [compiled] };
        }),
      )
      .handle("uploadRecording", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const recordingBytes = yield* decodeBase64Bytes(payload.recordingBase64).pipe(
            Effect.mapError(
              (error) =>
                new BadRequestError({ message: `Invalid recordingBase64: ${error.message}` }),
            ),
          );
          const computedSha256 = yield* sha256Hex(recordingBytes).pipe(
            Effect.mapError((error) => new InternalError({ message: error.message })),
          );
          if (computedSha256 !== payload.sha256) {
            return yield* new BadRequestError({
              message: "Recording SHA-256 does not match the declared sha256.",
            });
          }

          const decoded = yield* decodeRecording(recordingBytes).pipe(
            Effect.mapError(
              (error) => new BadRequestError({ message: `Invalid recording: ${error.message}` }),
            ),
          );
          if (decoded.header.runId !== params.runId) {
            return yield* new BadRequestError({
              message: "Recording header runId does not match the URL runId.",
            });
          }

          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing !== null) {
            if (existing.originalSha256 === computedSha256) {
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
            Effect.mapError((error) => new InternalError({ message: error.message })),
          );

          const originalObjectKey = `${session.userId}/runs/${params.runId}/${computedSha256}.lvrr`;
          const sampleObjectKey = `${session.userId}/runs/${params.runId}/${encodedSamples.sha256}.bin`;

          yield* backend.putRunObjectCreateOnly(
            originalObjectKey,
            recordingBytes,
            "application/octet-stream",
          );
          yield* backend.putRunObjectCreateOnly(
            sampleObjectKey,
            encodedSamples.bytes,
            "application/octet-stream",
          );

          const recorded = yield* backend.recordWatchRecording(
            session.userId,
            buildWatchRecordInput(
              params.runId,
              decoded,
              summarized,
              sampleObjectKey,
              encodedSamples.sha256,
              originalObjectKey,
              computedSha256,
            ),
          );

          if (recorded.status === "conflict") {
            return yield* new ConflictError({
              message: `Run ${params.runId} already exists with a different recording hash.`,
            });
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
          return {
            version: RUN_DOCUMENT_VERSION,
            runs: Arr.map(runs, toRunSummary),
          };
        }),
      )
      .handle("detail", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const run = yield* backend.getRun(session.userId, params.runId);
          if (run === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const bytes = yield* backend.getRunObject(run.sampleObjectKey);
          if (bytes === null) {
            return yield* new InternalError({
              message: `Sample object missing for run ${params.runId}.`,
            });
          }
          const columns = yield* decodeSampleColumns(bytes).pipe(
            Effect.mapError((error) => new InternalError({ message: error.message })),
          );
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
            stepResults: Arr.fromIterable(run.stepResults),
            trim: hasTrim ? { startSec: run.trimStartSec, endSec: run.trimEndSec } : null,
            canRestore: hasTrim,
          };
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          if (payload.shoeId !== undefined && payload.shoeId !== null) {
            const shoes = yield* backend.listShoes(session.userId);
            if (!Arr.some(shoes, (s) => s.id === payload.shoeId)) {
              return yield* new BadRequestError({
                message: `Shoe ${payload.shoeId} does not exist.`,
              });
            }
          }
          const updated = yield* backend.updateRun(session.userId, params.runId, payload);
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated),
          };
        }),
      )
      .handle("remove", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const deleted = yield* backend.deleteRun(session.userId, params.runId);
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          yield* backend.deleteRunObject(existing.sampleObjectKey);
          if (existing.originalObjectKey !== existing.sampleObjectKey) {
            yield* backend.deleteRunObject(existing.originalObjectKey);
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            deletedRunId: deleted.deletedId,
            changeSeq: deleted.changeSeq,
          };
        }),
      )
      .handle("trim", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const bytes = yield* backend.getRunObject(existing.sampleObjectKey);
          if (bytes === null) {
            return yield* new InternalError({
              message: `Sample object missing for run ${params.runId}.`,
            });
          }
          const originalColumns = yield* decodeSampleColumns(bytes).pipe(
            Effect.mapError((error) => new InternalError({ message: error.message })),
          );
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
          const runDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(existing.startedAt));
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: runDate,
            elapsedSec: trimmed.columns.elapsedSec,
            distanceM: trimmed.columns.distanceM,
            powerW: trimmed.columns.powerW,
            heartRateBpm: trimmed.columns.heartRateBpm,
          });

          const updated = yield* backend.applyRunMetricsUpdate(session.userId, existing.id, {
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
          });
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated),
            columns: toContractColumns(trimmed.columns),
            stepResults: Arr.fromIterable(updated.stepResults),
            trim: { startSec: validation.startSec, endSec: validation.endSec },
            canRestore: true,
          };
        }),
      )
      .handle("restore", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const bytes = yield* backend.getRunObject(existing.sampleObjectKey);
          if (bytes === null) {
            return yield* new InternalError({
              message: `Sample object missing for run ${params.runId}.`,
            });
          }
          const originalColumns = yield* decodeSampleColumns(bytes).pipe(
            Effect.mapError((error) => new InternalError({ message: error.message })),
          );
          if (existing.trimStartSec === null && existing.trimEndSec === null) {
            return {
              version: RUN_DOCUMENT_VERSION,
              run: toRunSummary(existing),
              columns: originalColumns,
              stepResults: Arr.fromIterable(existing.stepResults),
              trim: null,
              canRestore: false,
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
          const runDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(existing.startedAt));
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: runDate,
            elapsedSec: originalColumns.elapsedSec,
            distanceM: originalColumns.distanceM,
            powerW: originalColumns.powerW,
            heartRateBpm: originalColumns.heartRateBpm,
          });

          const updated = yield* backend.applyRunMetricsUpdate(session.userId, existing.id, {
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
          });
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated),
            columns: originalColumns,
            stepResults: Arr.fromIterable(updated.stepResults),
            trim: null,
            canRestore: false,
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

  const fitnessHandlers = HttpApiBuilder.group(LeveretApi, "fitness", (group) =>
    group.handle("report", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const report = yield* backend.getFitnessReport(session.userId);
        return {
          version: RUN_DOCUMENT_VERSION,
          latestCpWatts: report.latestCpWatts,
          series: Arr.fromIterable(report.series),
          cpHistory: Arr.fromIterable(report.cpHistory),
        };
      }),
    ),
  );

  const recordsHandlers = HttpApiBuilder.group(LeveretApi, "records", (group) =>
    group.handle("list", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const nowMs = yield* Clock.currentTimeMillis;
        const year = DateTime.getPartUtc(DateTime.makeUnsafe(nowMs), "year");
        const report = yield* backend.getRecords(session.userId, year);
        return {
          version: RUN_DOCUMENT_VERSION,
          year: report.year,
          distances: Arr.fromIterable(report.distances),
        };
      }),
    ),
  );

  const shoesHandlers = HttpApiBuilder.group(LeveretApi, "shoes", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const shoes = yield* backend.listShoes(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            shoes: Arr.fromIterable(shoes),
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const id = yield* Effect.sync(() => `shoe_${randomToken(12)}`);
          const shoe = yield* backend.createShoe(session.userId, id, payload);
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

  const routesHandlers = HttpApiBuilder.group(LeveretApi, "routes", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const routes = yield* backend.listRoutes(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            routes: Arr.fromIterable(routes),
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const id = yield* Effect.sync(() => `route_${randomToken(12)}`);
          const route = yield* backend.createRoute(session.userId, id, payload);
          return {
            version: RUN_DOCUMENT_VERSION,
            route,
          };
        }),
      )
      .handle("remove", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* backend.deleteRoute(session.userId, params.routeId);
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Route ${params.routeId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            deletedRouteId: deleted.deletedId,
            changeSeq: deleted.changeSeq,
          };
        }),
      ),
  );

  const stretchesHandlers = HttpApiBuilder.group(LeveretApi, "stretches", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const stretches = yield* backend.listStretches(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            stretches: Arr.fromIterable(stretches),
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          if (payload.routeId !== undefined && payload.routeId !== null) {
            const routes = yield* backend.listRoutes(session.userId);
            if (!Arr.some(routes, (r) => r.id === payload.routeId)) {
              return yield* new BadRequestError({
                message: `Route ${payload.routeId} does not exist.`,
              });
            }
          }
          if (payload.attempts !== undefined && payload.attempts.length > 0) {
            const runs = yield* backend.listRuns(session.userId);
            const runIds = new Set(Arr.map(runs, (r) => r.id));
            for (const attempt of payload.attempts) {
              if (!runIds.has(attempt.runId)) {
                return yield* new BadRequestError({
                  message: `Run ${attempt.runId} does not exist.`,
                });
              }
            }
          }
          const id = yield* Effect.sync(() => `stretch_${randomToken(12)}`);
          const stretch = yield* backend.createStretch(session.userId, id, payload);
          return {
            version: RUN_DOCUMENT_VERSION,
            stretch,
          };
        }),
      ),
  );

  const settingsHandlers = HttpApiBuilder.group(LeveretApi, "settings", (group) =>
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
          const settings = yield* backend.updateSettings(session.userId, payload);
          return {
            version: RUN_DOCUMENT_VERSION,
            settings,
          };
        }),
      ),
  );

  const planHandlers = HttpApiBuilder.group(LeveretApi, "plan", (group) =>
    group
      .handle("get", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const plan = yield* backend.getPlan(session.userId);
          return {
            version: PLAN_DOCUMENT_VERSION,
            plan,
          };
        }),
      )
      .handle("put", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          if (
            payload.goalRace !== null &&
            payload.goalRace.targetMinSec > payload.goalRace.targetMaxSec
          ) {
            return yield* new BadRequestError({
              message: "Goal race targetMinSec cannot exceed targetMaxSec.",
            });
          }
          for (const adaptation of payload.adaptations) {
            if (adaptation.startDate > adaptation.endDate) {
              return yield* new BadRequestError({
                message: `Adaptation ${adaptation.id} startDate cannot be after endDate.`,
              });
            }
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const plan = yield* backend.putPlan(session.userId, payload, nowMs);
          return {
            version: PLAN_DOCUMENT_VERSION,
            plan,
          };
        }),
      ),
  );

  const accountHandlers = HttpApiBuilder.group(LeveretApi, "account", (group) =>
    group
      .handle("sessions", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            sessions: Arr.fromIterable(sessions),
          };
        }),
      )
      .handle("revokeSession", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          yield* backend.auth.revokeSession({
            userId: session.userId,
            sessionId: params.sessionId,
            currentDeviceId: session.deviceId,
          });
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            revokedSessionId: params.sessionId,
          };
        }),
      )
      .handle("exportData", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const [settings, shoes, routes, stretches, plan, runs] = yield* Effect.all([
            backend.getSettings(session.userId),
            backend.listShoes(session.userId),
            backend.listRoutes(session.userId),
            backend.listStretches(session.userId),
            backend.getPlan(session.userId),
            backend.listRuns(session.userId),
          ]);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            exportedAt: toIsoDateTime(nowMs),
            settings,
            shoes: Arr.fromIterable(shoes),
            routes: Arr.fromIterable(routes),
            stretches: Arr.fromIterable(stretches),
            plan,
            runs: Arr.map(runs, toRunSummary),
          };
        }),
      )
      .handle("getDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const [state, sessions] = yield* Effect.all([
            backend.getAccountDeletion(session.userId),
            backend.auth.listSessions(session.userId, session.tokenHash),
          ]);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            scheduledFor:
              state.scheduledForMs === null ? null : toIsoDateTime(state.scheduledForMs),
            counts: {
              runs: state.counts.runs,
              routes: state.counts.routes,
              stretches: state.counts.stretches,
              shoes: state.counts.shoes,
              sessions: sessions.length,
            },
          };
        }),
      )
      .handle("scheduleDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const scheduledForMs = nowMs + DELETION_GRACE_PERIOD_MS;
          const state = yield* backend.setAccountDeletion(session.userId, scheduledForMs, nowMs);
          yield* backend.auth.revokeNonCurrentSessionsForDeletion(
            session.userId,
            session.tokenHash,
          );
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            scheduledFor:
              state.scheduledForMs === null ? null : toIsoDateTime(state.scheduledForMs),
            counts: {
              runs: state.counts.runs,
              routes: state.counts.routes,
              stretches: state.counts.stretches,
              shoes: state.counts.shoes,
              sessions: sessions.length,
            },
          };
        }),
      )
      .handle("cancelDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const [state, sessions] = yield* Effect.all([
            backend.setAccountDeletion(session.userId, null, nowMs),
            backend.auth.listSessions(session.userId, session.tokenHash),
          ]);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            scheduledFor: null,
            counts: {
              runs: state.counts.runs,
              routes: state.counts.routes,
              stretches: state.counts.stretches,
              shoes: state.counts.shoes,
              sessions: sessions.length,
            },
          };
        }),
      ),
  );

  return HttpApiBuilder.layer(LeveretApi).pipe(
    Layer.provide([
      healthHandlers,
      authHandlers,
      importsHandlers,
      runsHandlers,
      fitnessHandlers,
      recordsHandlers,
      shoesHandlers,
      routesHandlers,
      stretchesHandlers,
      settingsHandlers,
      planHandlers,
      accountHandlers,
    ]),
    Layer.provide(sessionAuthLayer),
  );
};

const unauthenticatedBackend: ApiBackend = {
  auth: {
    secureCookie: false,
    beginRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginLogin: Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeLogin: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    verifySessionToken: () =>
      Effect.fail(new Unauthorized({ message: "Missing or invalid session." })),
    logoutSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    createWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    claimWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    pollWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listSessions: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeNonCurrentSessionsForDeletion: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
  },
  putRunObjectCreateOnly: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  deleteRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  recordRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordWatchRecording: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRuns: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getFitnessReport: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecords: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listShoes: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRoutes: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listStretches: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  applyRunMetricsUpdate: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  putPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
};

/** Default API routes layer for unit tests exercising public endpoints and 401 checks. */
export const apiRoutes: Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> = makeApiRoutes(unauthenticatedBackend);
