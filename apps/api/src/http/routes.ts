/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and `SessionAuth` middleware.
 */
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
import { PREPARED_RUN_VERSION } from "@leveret/contract/PreparedRun";
import { RECORDING_FORMAT_VERSION } from "@leveret/contract/Recording";
import { RUN_DOCUMENT_VERSION, type RunSummary } from "@leveret/contract/Runs";
import { decodeSampleColumns, encodeSampleColumns, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { parseFitBuffer } from "@leveret/ingest/FitParser";
import { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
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
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { decodeBase64Bytes, sha256HexString } from "../auth/crypto.ts";
import type { PasskeyAuthService } from "../auth/service.ts";
import type {
  RecordRunInput,
  RecordRunResult,
  RecordWatchRecordingResult,
  StoredFitnessReport,
  StoredRun,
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
  readonly getFitnessReport: (userId: string) => Effect.Effect<StoredFitnessReport, InternalError>;
}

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

          const recorded = yield* backend.recordWatchRecording(session.userId, {
            id: params.runId,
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
            stepResults: summarized.stepResults,
            ...(decoded.header.family === undefined ? {} : { family: decoded.header.family }),
            powerW: summarized.columns.powerW,
            sampleObjectKey,
            sampleSha256: encodedSamples.sha256,
            originalObjectKey,
            originalSha256: computedSha256,
          });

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
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(run),
            columns,
            stepResults: Arr.fromIterable(run.stepResults),
          };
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

  return HttpApiBuilder.layer(LeveretApi).pipe(
    Layer.provide([healthHandlers, authHandlers, importsHandlers, runsHandlers, fitnessHandlers]),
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
  },
  putRunObjectCreateOnly: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  recordRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordWatchRecording: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRuns: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getFitnessReport: () =>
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
