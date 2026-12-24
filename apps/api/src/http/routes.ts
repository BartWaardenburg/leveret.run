/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and its middleware.
 */
import { ACCOUNT_DOCUMENT_VERSION, type AccountDeletionStatus } from "@leveret/contract/Account";
import { LeveretApi } from "@leveret/contract/Api";
import { CurrentSession, PASSKEY_DOCUMENT_VERSION } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PasskeyCheckRequired,
  Unauthorized,
} from "@leveret/contract/Errors";
import { PLAN_DOCUMENT_VERSION } from "@leveret/contract/Plan";
import { RECORDING_FORMAT_VERSION, RECORDING_TOO_LONG_TEXT } from "@leveret/contract/Recording";
import {
  RUN_DOCUMENT_VERSION,
  type RunDeleteEffect,
  type RunHalves,
  type RunSampleColumnsDocument,
  type RunStepResult,
  RunSummary,
  type RunWeather,
  type StravaActivityUpload,
  type StravaImportResult,
  type RunTrashItem,
} from "@leveret/contract/Runs";
import type { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import type { PredictionEffect } from "@leveret/contract/Prediction";
import { SavedRoute } from "@leveret/contract/Routes";
import { Shoe } from "@leveret/contract/Shoes";
import { PersonalStretch } from "@leveret/contract/Stretches";
import { DEFAULT_MCP_SCOPES, MCP_DOCUMENT_VERSION } from "@leveret/contract/Mcp";
import {
  type DecodeRefusal,
  decodeSampleColumns,
  encodeSampleColumns,
  type RunSampleColumns,
  sha256Hex,
} from "@leveret/ingest/ColumnCodec";
import { isDuplicateRun } from "@leveret/ingest/Duplicate";
import { parseFitBuffer, type ParsedRun } from "@leveret/ingest/FitParser";
import { parseStravaActivityFile, StravaNotRunError } from "@leveret/ingest/StravaActivity";
import { isStravaRunType } from "@leveret/ingest/StravaArchive";
import { lackTargets, withRecordedTargets } from "@leveret/ingest/StepTargets";
import { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
import { extractRunBestEfforts } from "@leveret/models/bestEfforts";
import { computeRunHalves, computeSteadyEfficiency } from "@leveret/models/efficiency";
import {
  type RunTrimSampleColumns,
  sliceSampleColumns,
  summarizeRunColumns,
  trimRunSamples,
  validateTrimRange,
} from "@leveret/models/Trim";
import { stretchTrack, trackBox } from "@leveret/models/Stretch";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { decodeBase64Bytes, randomToken, sha256HexString } from "../auth/crypto.ts";
import type { PasskeyAuthService } from "../auth/service.ts";
import { isPasskeyCheckValid } from "../auth/sessionLife.ts";
import { toExportDocument } from "../account/exportDocument.ts";
import {
  listArchives,
  openArchive,
  readRunFiles,
  resolveRunFiles,
} from "../account/exportFiles.ts";
import {
  accountPurgeStarted,
  dequeueAccountDeletion,
  enqueueAccountDeletion,
  restoreAccountDeletion,
} from "../account/purge.ts";
import { type AccountsSql, AccountsStoreError } from "../auth/store.ts";
import { describeError, orInternal } from "../errors/internalError.ts";
import { noMapTiles } from "../maps/backend.ts";
import { makeRouteService, type RouteService } from "../routing/service.ts";
import type { McpTokenService } from "../mcp/tokens.ts";
import { refusedStart } from "../time/localDate.ts";
import { preparedRunSet, preparedRunsV1 } from "../plan/prepared.ts";
import {
  applyBatch,
  generateRunnerPlan,
  type PlanBackend,
  removeScheduledRun,
  removeWorkout,
  saveWorkout,
  scheduledRunList,
  suggestWorkouts,
  scheduleRun,
  workoutCatalogue,
  workoutList,
} from "../plan/service.ts";
import { toPlannedForRun } from "../plan/present.ts";
import { toPredictionDocument } from "../prediction/document.ts";
import { noWeather, type WeatherLookup } from "../weather/WeatherKit.ts";
import { requestDecodingLayer } from "./requestDecoding.ts";
import {
  idsKey,
  incompleteKey,
  planInputProblem,
  presentList,
  settingsInputProblem,
  toRunSummary,
} from "./documents.ts";
import { readRunColumns } from "./runColumns.ts";
import { clearSessionCookie, makeSessionAuthLayer, setSessionCookie } from "./sessionAuth.ts";
import type { TileBackend } from "./tileRoutes.ts";
import type { ComparisonSource } from "../userStore/comparison.ts";
import { DeletedRunIdError } from "../userStore/schema.ts";
import type {
  PurgedRuns,
  DeleteEntityResult,
  ExportSource,
  OriginalRunSummary,
  PlanWriteError,
  PredictionSource,
  RecordRunInput,
  RecordRunResult,
  RecordWatchRecordingResult,
  RunDocumentSource,
  StaleZoneFillError,
  StoredAccountDeletionChange,
  StoredAccountDeletionState,
  StoredCreateRouteInput,
  StoredCreateShoeInput,
  StoredCreateStretchInput,
  StoredFitnessReport,
  StoredList,
  StoredPartList,
  StoredPlan,
  StoredPutPlanInput,
  StoredRecordsReport,
  StoredRoute,
  StoredRun,
  StoredRunList,
  StoredRunMetricsUpdate,
  StoredRunPatch,
  StoredSettings,
  StoredShoe,
  StoredStretch,
  StoredUpdateRouteInput,
  StoredUpdateSettingsInput,
  StoredUpdateShoeInput,
  StoredUpdateStretchInput,
  StretchMeasurement,
} from "../userStore/schema.ts";
import type { StoredRunObjects } from "../userStore/runObjects.ts";
import type { ZoneFill, ZoneFillPlan } from "../userStore/zoneFill.ts";
import type { UploadFile } from "../userStore/runFiles.ts";
import { bodyLimitLayer } from "./bodyLimit.ts";
import { clientAddressKey } from "./clientAddress.ts";
import { removeUnusedFiles, uploadRun } from "./runUpload.ts";
import { measureSource } from "./stretchSource.ts";
import { saveSettings } from "./zoneFillLoads.ts";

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
  /** Records the files of an upload, and gives the unused files of earlier ones to remove. */
  readonly openUpload: (
    userId: string,
    files: ReadonlyArray<UploadFile>,
  ) => Effect.Effect<ReadonlyArray<string>, InternalError>;
  /** Stops an upload, and gives the files that no run owns. */
  readonly releaseUpload: (
    userId: string,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, InternalError>;
  /** Forgets files that the object store no longer has. */
  readonly forgetFiles: (
    userId: string,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<void, InternalError>;
  /** The identifier for an import. It is never one of a deleted run. */
  readonly getImportRunId: (userId: string, baseId: string) => Effect.Effect<string, InternalError>;
  readonly recordRun: (
    userId: string,
    input: RecordRunInput,
  ) => Effect.Effect<RecordRunResult, DeletedRunIdError | InternalError>;
  readonly recordWatchRecording: (
    userId: string,
    input: RecordRunInput,
  ) => Effect.Effect<RecordWatchRecordingResult, InternalError>;
  readonly listRuns: (userId: string) => Effect.Effect<StoredRunList, InternalError>;
  readonly getRun: (
    userId: string,
    runId: string,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  /** The hash of the original of a stored or a deleted run. */
  readonly getRecordingHash: (
    userId: string,
    runId: string,
  ) => Effect.Effect<string | null, InternalError>;
  readonly getRunDocument: (
    userId: string,
    runId: string,
    nowMs: number,
  ) => Effect.Effect<RunDocumentSource | null, InternalError>;
  /** What compares with a run, or `null` for an unknown run. */
  readonly getRunComparison: (
    userId: string,
    runId: string,
  ) => Effect.Effect<ComparisonSource | null, InternalError>;
  /** The object keys of all stored runs. */
  readonly listRunObjects: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<StoredRunObjects>, InternalError>;
  /** The size of each run object of a user in R2, by key. */
  readonly listRunObjectSizes: (
    userId: string,
  ) => Effect.Effect<ReadonlyMap<string, number>, InternalError>;
  readonly getExportSource: (userId: string) => Effect.Effect<ExportSource, InternalError>;
  readonly updateRun: (
    userId: string,
    runId: string,
    patch: StoredRunPatch,
  ) => Effect.Effect<StoredRun | null, PlanWriteError | InternalError>;
  readonly trashRun: (
    userId: string,
    runId: string,
    baseChangeSeq: number | null,
  ) => Effect.Effect<DeleteEntityResult | null, PlanWriteError | InternalError>;
  /** What a delete of the run changes, or `null` for an unknown run. */
  readonly getDeleteEffect: (
    userId: string,
    runId: string,
    nowMs: number,
  ) => Effect.Effect<RunDeleteEffect | null, InternalError>;
  readonly getRunTrash: (userId: string) => Effect.Effect<StoredList<RunTrashItem>, InternalError>;
  /** Brings a deleted run back, or gives `null` when it is not in the trash. */
  readonly restoreDeletedRun: (
    userId: string,
    runId: string,
    baseChangeSeq: number,
  ) => Effect.Effect<StoredRun | null, PlanWriteError | InternalError>;
  /** Removes the expired runs of the trash, and gives the files to remove. */
  readonly dropExpiredRuns: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<PurgedRuns, InternalError>;
  readonly getFitnessReport: (userId: string) => Effect.Effect<StoredFitnessReport, InternalError>;
  readonly getPrediction: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<PredictionSource, InternalError>;
  readonly getRecords: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<StoredRecordsReport, InternalError>;
  readonly listShoes: (userId: string) => Effect.Effect<StoredList<StoredShoe>, InternalError>;
  readonly createShoe: (
    userId: string,
    id: string,
    input: StoredCreateShoeInput,
  ) => Effect.Effect<StoredShoe, PlanWriteError | InternalError>;
  readonly updateShoe: (
    userId: string,
    shoeId: string,
    patch: StoredUpdateShoeInput,
  ) => Effect.Effect<StoredShoe | null, InternalError>;
  readonly listRoutes: (userId: string) => Effect.Effect<StoredList<StoredRoute>, InternalError>;
  readonly createRoute: (
    userId: string,
    id: string,
    input: StoredCreateRouteInput,
  ) => Effect.Effect<StoredRoute, PlanWriteError | InternalError>;
  readonly updateRoute: (
    userId: string,
    routeId: string,
    input: StoredUpdateRouteInput,
  ) => Effect.Effect<StoredRoute | null, PlanWriteError | InternalError>;
  readonly deleteRoute: (
    userId: string,
    routeId: string,
  ) => Effect.Effect<DeleteEntityResult | null, InternalError>;
  readonly listStretches: (
    userId: string,
  ) => Effect.Effect<StoredPartList<StoredStretch>, InternalError>;
  /** Creates a stretch. `measured` holds what the samples of its source give. */
  readonly createStretch: (
    userId: string,
    id: string,
    input: StoredCreateStretchInput,
    measured: StretchMeasurement | null,
  ) => Effect.Effect<StoredStretch, PlanWriteError | InternalError>;
  readonly updateStretch: (
    userId: string,
    stretchId: string,
    input: StoredUpdateStretchInput,
  ) => Effect.Effect<StoredStretch | null, PlanWriteError | InternalError>;
  readonly deleteStretch: (
    userId: string,
    stretchId: string,
    baseChangeSeq: number | undefined,
  ) => Effect.Effect<DeleteEntityResult | null, PlanWriteError | InternalError>;
  readonly getSettings: (userId: string) => Effect.Effect<StoredSettings, InternalError>;
  /** The runs whose load changes when the runs without a zone get `timeZone`. */
  readonly listZoneFillRuns: (
    userId: string,
    timeZone: string,
  ) => Effect.Effect<ZoneFillPlan, InternalError>;
  readonly updateSettings: (
    userId: string,
    patch: StoredUpdateSettingsInput,
    fill: ZoneFill | null,
  ) => Effect.Effect<StoredSettings, PlanWriteError | StaleZoneFillError | InternalError>;
  readonly updateRunMetrics: (
    userId: string,
    runId: string,
    update: StoredRunMetricsUpdate,
    baseChangeSeq: number | null,
    nowMs: number,
  ) => Effect.Effect<RunDocumentSource | null, PlanWriteError | InternalError>;
  readonly getPlan: (userId: string) => Effect.Effect<StoredPlan | null, InternalError>;
  readonly putPlan: (
    userId: string,
    input: StoredPutPlanInput,
    nowMs: number,
  ) => Effect.Effect<StoredPlan, PlanWriteError | InternalError>;
  readonly getAccountDeletion: (
    userId: string,
  ) => Effect.Effect<StoredAccountDeletionState, InternalError>;
  readonly setAccountDeletion: (
    userId: string,
    scheduledForMs: number | null,
    nowMs: number,
  ) => Effect.Effect<StoredAccountDeletionChange, InternalError>;
  readonly setRunWeather: (
    userId: string,
    runId: string,
    weather: RunWeather,
  ) => Effect.Effect<boolean, InternalError>;
  /** The saved workouts and the scheduled runs. */
  readonly plan: PlanBackend;
  /** The accounts database: the purge queue of scheduled deletions. */
  readonly accountsSql: AccountsSql;
  readonly mcpTokens: McpTokenService;
  readonly weather: WeatherLookup;
  /** The map manifest, the tiles and the glyphs. */
  readonly tiles: TileBackend;
  /** The route snapping, the elevation of a line, and the state of the router. */
  readonly routing: RouteService;
}

const DELETION_GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000;

const toIsoDateTime = (epochMs: number): string => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

/** The `AccountDeletionStatus` document of a deletion state and a session count. */
const deletionStatus = (
  state: StoredAccountDeletionState,
  sessions: number,
): AccountDeletionStatus => ({
  version: ACCOUNT_DOCUMENT_VERSION,
  scheduledFor: state.scheduledForMs === null ? null : toIsoDateTime(state.scheduledForMs),
  counts: {
    runs: state.counts.runs,
    routes: state.counts.routes,
    stretches: state.counts.stretches,
    shoes: state.counts.shoes,
    workouts: state.counts.workouts,
    scheduledRuns: state.counts.scheduledRuns,
    sessions,
  },
});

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
  if (Str.endsWith(".gpx")(lower)) {
    return "application/gpx+xml";
  }
  if (Str.endsWith(".gz")(lower)) {
    return "application/gzip";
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

/** The full session, when its last passkey check is recent enough for a sensitive action. */
const requirePasskeyCheck = Effect.gen(function* () {
  const session = yield* requireFullSession;
  if (!isPasskeyCheckValid(session.passkeyCheckedAt, yield* Clock.currentTimeMillis)) {
    return yield* new PasskeyCheckRequired({
      message: "This action needs a new passkey check.",
    });
  }
  return session;
});

/** The name of a passkey without the spaces around it. */
const passkeyLabel = (text: string): Effect.Effect<string, BadRequestError> => {
  const label = Str.trim(text);
  return label === ""
    ? Effect.fail(new BadRequestError({ message: "The passkey label cannot be empty." }))
    : Effect.succeed(label);
};

/** The time that a client keeps to start an action after it read the state of the passkey check. */
const CHECK_MARGIN_MS = 60 * 1000;

/** The keys of a run detail that a run without a plan or without an earlier prediction leaves out. */
const contextKeys = ({
  planned,
  predictionEffect,
}: RunDocumentSource): {
  readonly planned?: PlannedForRun;
  readonly predictionEffect?: PredictionEffect;
} => ({
  ...(planned === null ? {} : { planned: toPlannedForRun(planned) }),
  ...(predictionEffect === null ? {} : { predictionEffect }),
});

/** Reads a run with its scheduled run, or fails for an unknown run. */
const requireRunDocument = (
  backend: ApiBackend,
  userId: string,
  runId: string,
): Effect.Effect<RunDocumentSource, NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const document = yield* backend.getRunDocument(userId, runId, yield* Clock.currentTimeMillis);
    return document ?? (yield* new NotFoundError({ message: `Run ${runId} not found.` }));
  });

/**
 * The steps of a run detail. A step on heart rate or pace gets its target from
 * the original recording. Without a readable recording the steps go without it.
 */
const detailSteps = (
  backend: ApiBackend,
  { id, originalObjectKey, stepResults }: StoredRun,
): Effect.Effect<Array<RunStepResult>> =>
  Str.endsWith(".lvrr")(originalObjectKey) && lackTargets(stepResults)
    ? backend.getRunObject(originalObjectKey).pipe(
        Effect.flatMap((bytes) =>
          bytes === null
            ? Effect.succeed([])
            : Effect.map(decodeRecording(bytes), ({ header }) => header.stepEvents),
        ),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("A recording gives no step targets", {
              runId: id,
              cause: describeError(error),
            }),
            [],
          ),
        ),
        Effect.map((events) => Arr.fromIterable(withRecordedTargets(stepResults, events))),
      )
    : Effect.succeed(Arr.fromIterable(stepResults));

/**
 * The halves of the last run, from its samples. A run whose samples do not
 * read keeps its other values, so the answer goes without the halves.
 */
const lastHalves = (
  backend: ApiBackend,
  { halves, last }: ComparisonSource,
): Effect.Effect<RunHalves | null> =>
  halves === null
    ? Effect.succeed(null)
    : backend.getRunObject(halves.sampleObjectKey).pipe(
        Effect.flatMap((bytes) =>
          bytes === null
            ? Effect.succeed(null)
            : Effect.map(decodeSampleColumns(bytes), (columns) =>
                computeRunHalves(columns, halves.parts),
              ),
        ),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("The samples of a run give no halves", { runId: last?.runId, error }),
            null,
          ),
        ),
      );

/** The HTTP error of a plan read. A read has no revision, so it cannot conflict. */
const planReadFailure = (error: PlanWriteError | InternalError): BadRequestError | InternalError =>
  error._tag === "@leveret/api/PlanWriteError"
    ? new BadRequestError({ message: error.message })
    : error;

/** The HTTP error of a write that the store refuses only for its base, its token or its identifier. */
const planConflict = ({ message }: PlanWriteError): Effect.Effect<never, ConflictError> =>
  Effect.fail(new ConflictError({ message }));

/** The HTTP error of a plan write that the store refused. */
const planWriteFailure = (
  error: PlanWriteError | InternalError,
): BadRequestError | ConflictError | InternalError =>
  error._tag === "@leveret/api/PlanWriteError" && error.code === "conflict"
    ? new ConflictError({ message: error.message })
    : planReadFailure(error);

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
    powerSource: decoded.header.powerSource,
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
    timeZone: decoded.header.timeZone ?? null,
    preparedRunId: decoded.header.preparedRunId,
    box: trackBox(stretchTrack(summarized.columns)),
  };
};

/** The time that a WeatherKit lookup may take before the ingest goes on without weather. */
const WEATHER_TIMEOUT = "4 seconds";

/** The first sample with a position, or `null` for a run without GPS. */
const firstPosition = (
  columns: RunSampleColumns,
): { readonly lat: number; readonly lon: number; readonly elapsedSec: number } | null => {
  for (let index = 0; index < columns.lat.length; index += 1) {
    const lat = columns.lat[index];
    const lon = columns.lon[index];
    if (lat !== null && lat !== undefined && lon !== null && lon !== undefined) {
      return { lat, lon, elapsedSec: columns.elapsedSec[index] ?? 0 };
    }
  }
  return null;
};

/**
 * Adds the WeatherKit conditions at the start to a new run. A missing
 * position, no WeatherKit values, a timeout, or a WeatherKit failure leaves
 * the run without weather and never fails the ingest.
 */
const enrichRunWeather = (
  backend: ApiBackend,
  userId: string,
  runId: string,
  columns: RunSampleColumns,
  startedAtMs: number,
): Effect.Effect<void> => {
  const position = firstPosition(columns);
  if (position === null) {
    return Effect.void;
  }
  return backend.weather
    .lookup({
      lat: position.lat,
      lon: position.lon,
      atMs: startedAtMs + position.elapsedSec * 1000,
    })
    .pipe(
      Effect.flatMap((weather) =>
        weather === null
          ? Effect.void
          : Effect.asVoid(backend.setRunWeather(userId, runId, weather)),
      ),
      Effect.timeout(WEATHER_TIMEOUT),
      Effect.catchCause((cause) => Effect.logWarning("Run weather enrichment failed", cause)),
    );
};

/** The number of times that an import asks for another identifier after a delete of its run. */
const DELETED_RUN_ID_RETRIES = 2;

/** The original file of an imported run: its bytes and its file ending, for example `fit.gz`. */
interface ImportedOriginal {
  readonly bytes: Uint8Array;
  readonly extension: string;
}

/**
 * Stores a parsed run: the original file and the column samples in R2, and
 * the summary in the user store, which applies the ADR 0008 duplicate rule.
 * A new run gets its weather. A delete can close the identifier before the
 * store write: the import then takes the next one with a new upload.
 */
const ingestParsedRun = (
  backend: ApiBackend,
  userId: string,
  parsed: ParsedRun,
  original: ImportedOriginal,
  options: {
    readonly filename: string;
    readonly title?: string;
    readonly strydCpWatts: number | null;
    readonly timeZone: string | null;
  },
): Effect.Effect<RecordRunResult, InternalError> =>
  Effect.gen(function* () {
    const originalSha256 = yield* sha256Hex(original.bytes).pipe(orInternal("run.import"));
    const encoded = yield* encodeSampleColumns(parsed.columns).pipe(orInternal("run.import"));
    const sourceHash = yield* sha256HexString(parsed.sourceId).pipe(orInternal("run.import"));
    const steady = computeSteadyEfficiency(parsed.columns.powerW, parsed.columns.heartRateBpm);

    const summary = {
      sourceId: parsed.sourceId,
      filename: options.filename,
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
      strydCpWatts: options.strydCpWatts,
      powerSource: parsed.powerSource,
      signature64: parsed.signature64,
      bestPowers: parsed.bestPowers,
      decouplingPct: steady?.decouplingPct ?? null,
      efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
      ...(options.title === undefined ? {} : { title: options.title }),
      powerW: parsed.columns.powerW,
      sampleSha256: encoded.sha256,
      originalSha256,
      timeZone: options.timeZone,
      box: trackBox(stretchTrack(parsed.columns)),
    };

    const attempt = Effect.gen(function* () {
      const runId = yield* backend.getImportRunId(userId, `run_${Str.slice(0, 16)(sourceHash)}`);
      const bestEfforts = extractRunBestEfforts({
        runId,
        date: DateTime.formatIsoDateUtc(DateTime.makeUnsafe(parsed.startedAtMs)),
        elapsedSec: parsed.columns.elapsedSec,
        distanceM: parsed.columns.distanceM,
        powerW: parsed.columns.powerW,
        heartRateBpm: parsed.columns.heartRateBpm,
      });
      return yield* uploadRun(
        backend,
        userId,
        runId,
        { original: { ...original, sha256: originalSha256 }, samples: encoded },
        (keys) => backend.recordRun(userId, { ...summary, ...keys, id: runId, bestEfforts }),
        ({ deduplicated }) => !deduplicated,
      );
    });
    const stored = yield* attempt.pipe(
      Effect.retry({ times: DELETED_RUN_ID_RETRIES, while: Schema.is(DeletedRunIdError) }),
      Effect.mapError((error) =>
        Schema.is(DeletedRunIdError)(error)
          ? new InternalError({ message: "The run changed during this request. Try again." })
          : error,
      ),
    );
    if (!stored.deduplicated) {
      yield* enrichRunWeather(backend, userId, stored.runId, parsed.columns, parsed.startedAtMs);
    }
    return stored;
  });

/** The last segment of a path. */
const baseName = (path: string): string => {
  const segments = Str.split("/")(path);
  return segments[segments.length - 1] ?? path;
};

/** The file ending of an archive path after its base name, for example `fit.gz`. */
const fileExtension = (path: string): string => {
  const name = Str.toLowerCase(baseName(path));
  return Option.match(Str.indexOf(".")(name), {
    onNone: () => "bin",
    onSome: (dot) => Str.slice(dot + 1)(name),
  });
};

/** A run that the import compares new activities with: stored runs and runs of this batch. */
interface KnownRun {
  readonly id: string;
  readonly sourceId: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
}

const stravaResult = (
  activity: StravaActivityUpload,
  status: StravaImportResult["status"],
  runId: string | null,
  reason: string | null,
): StravaImportResult => ({ path: activity.path, status, runId, reason });

/** Why the API does not import an activity file: it is not a run, or it does not read. */
interface StravaReadProblem {
  readonly status: "skipped" | "failed";
  readonly reason: string;
}

/** The bytes and the parsed run of an activity file, or the reason that the API does not import it. */
const readStravaActivity = (
  activity: StravaActivityUpload,
): Effect.Effect<{ readonly bytes: Uint8Array; readonly parsed: ParsedRun }, StravaReadProblem> =>
  decodeBase64Bytes(activity.dataBase64).pipe(
    Effect.mapError((): StravaReadProblem => ({
      status: "failed",
      reason: "The file data is not base64.",
    })),
    Effect.flatMap((bytes) =>
      parseStravaActivityFile(activity.path, bytes, activity.activityId ?? null).pipe(
        Effect.map((parsed) => ({ bytes, parsed })),
        Effect.mapError((error): StravaReadProblem => ({
          status: Schema.is(StravaNotRunError)(error) ? "skipped" : "failed",
          reason: error.message,
        })),
        Effect.tap(({ parsed }) => {
          const reason = refusedStart(parsed.startedAtMs);
          return reason === null
            ? Effect.void
            : Effect.fail<StravaReadProblem>({ status: "failed", reason });
        }),
      ),
    ),
  );

/** The ingest options of an activity: its file name, zone and title. */
const stravaIngestOptions = (activity: StravaActivityUpload) => {
  const title = Str.trim(activity.name ?? "");
  return {
    filename: baseName(activity.path),
    strydCpWatts: null,
    timeZone: activity.timeZone ?? null,
    ...(title === "" ? {} : { title }),
  };
};

/**
 * Imports one activity of a Strava export. An activity that is not a run is
 * skipped: the CSV row or the GPX `<type>` tells the sport. A run that
 * matches a known run under the ADR 0008 rule is a duplicate and writes
 * nothing. A storage failure fails only this activity, so the results of
 * the other activities stay correct. `known` grows with each imported run.
 */
const importStravaActivity = (
  backend: ApiBackend,
  userId: string,
  activity: StravaActivityUpload,
  known: Array<KnownRun>,
): Effect.Effect<StravaImportResult> =>
  Effect.gen(function* () {
    if (activity.activityType !== undefined && !isStravaRunType(activity.activityType)) {
      return stravaResult(activity, "skipped", null, `${activity.activityType} is not a run.`);
    }
    const read = yield* Effect.result(readStravaActivity(activity));
    if (read._tag === "Failure") {
      return stravaResult(activity, read.failure.status, null, read.failure.reason);
    }
    const { bytes, parsed } = read.success;
    const window = {
      sourceId: parsed.sourceId,
      startedAtMs: parsed.startedAtMs,
      durationSec: parsed.durationSec,
    };
    const duplicate = Arr.findFirst(known, (candidate) => isDuplicateRun(candidate, window));
    if (duplicate._tag === "Some") {
      return stravaResult(activity, "duplicate", duplicate.value.id, null);
    }
    const stored = yield* Effect.result(
      ingestParsedRun(
        backend,
        userId,
        parsed,
        { bytes, extension: fileExtension(activity.path) },
        stravaIngestOptions(activity),
      ),
    );
    if (stored._tag === "Failure") {
      yield* Effect.logWarning("Strava activity import failed", {
        path: activity.path,
      });
      return stravaResult(activity, "failed", null, "Not stored");
    }
    known.push({ id: stored.success.runId, ...window });
    return stravaResult(
      activity,
      stored.success.deduplicated ? "duplicate" : "imported",
      stored.success.runId,
      null,
    );
  });

type RecordingRefusal = DecodeRefusal | "damage";

/**
 * The answers to a recording that does not decode. The watch shows the text in
 * at most three short lines and stops the upload, so the text tells when the
 * run itself is good.
 */
const RECORDING_REFUSAL_TEXTS: Readonly<Record<RecordingRefusal, string>> = {
  damage: "The recording is damaged or incomplete.",
  version: "The run is safe on your watch. Update the app to upload it.",
  size: RECORDING_TOO_LONG_TEXT,
};

/** How long a client may keep the map manifest, in seconds. */
const MAP_MANIFEST_MAX_AGE = 300;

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

  /** Counts the request of a caller without a session against the limit of its address. */
  const limitSignIn = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ headers }) =>
    backend.auth.limitSignIn(clientAddressKey(headers)),
  );

  const authHandlers = HttpApiBuilder.group(LeveretApi, "auth", (group) =>
    group
      .handle("registerOptions", ({ payload }) =>
        Effect.andThen(limitSignIn, backend.auth.beginRegister(payload.deviceLabel)),
      )
      .handle("registerVerify", ({ payload }) =>
        Effect.gen(function* () {
          yield* limitSignIn;
          const result = yield* backend.auth.completeRegister({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* setSessionCookie(backend.auth, result.sessionToken);
          return result;
        }),
      )
      .handle("loginOptions", () => Effect.andThen(limitSignIn, backend.auth.beginLogin))
      .handle("loginVerify", ({ payload }) =>
        Effect.gen(function* () {
          yield* limitSignIn;
          const result = yield* backend.auth.completeLogin({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* setSessionCookie(backend.auth, result.sessionToken);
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
      .handle("checkStatus", () =>
        Effect.gen(function* () {
          const { passkeyCheckedAt } = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          return { needed: !isPasskeyCheckValid(passkeyCheckedAt, nowMs + CHECK_MARGIN_MS) };
        }),
      )
      .handle("checkOptions", () => Effect.flatMap(requireFullSession, backend.auth.beginCheck))
      .handle("checkVerify", ({ payload }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requireFullSession;
          yield* backend.auth.completeCheck({ userId, tokenHash, ...payload });
          return { ok: true as const };
        }),
      )
      .handle("logout", () =>
        Effect.gen(function* () {
          // A session of each scope can end itself. The request names no session, so it can end no other one.
          const session = yield* CurrentSession;
          yield* backend.auth.logoutSession(session.tokenHash, session.userId);
          yield* clearSessionCookie(backend.auth);
          return { ok: true as const };
        }),
      )
      .handle("watchCode", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = clientAddressKey(request.headers);
          return yield* backend.auth.createWatchCode(payload.deviceLabel, clientKey);
        }),
      )
      .handle("watchClaim", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = clientAddressKey(request.headers);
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

  const runsHandlers = HttpApiBuilder.group(LeveretApi, "runs", (group) =>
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

  const preparedRunsHandlers = HttpApiBuilder.group(LeveretApi, "preparedRuns", (group) =>
    group.handle("list", () =>
      Effect.gen(function* () {
        const session = yield* CurrentSession;
        const nowMs = yield* Clock.currentTimeMillis;
        const source = yield* backend.plan.getPreparedSource(session.userId, nowMs);
        return yield* preparedRunSet(source, nowMs);
      }),
    ),
  );

  const workoutsHandlers = HttpApiBuilder.group(LeveretApi, "workouts", (group) =>
    group
      .handle("list", () =>
        Effect.flatMap(requireFullSession, (session) => workoutList(backend.plan, session.userId)),
      )
      .handle("catalogue", () =>
        Effect.flatMap(requireFullSession, (session) =>
          workoutCatalogue(backend.plan, session.userId),
        ),
      )
      .handle("today", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          suggestWorkouts(backend.plan, session.userId, payload.date).pipe(
            Effect.mapError(planReadFailure),
          ),
        ),
      )
      .handle("put", ({ params, payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          saveWorkout(backend.plan, session.userId, params.workoutId, payload).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
      )
      .handle("remove", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* removeWorkout(
            backend.plan,
            session.userId,
            params.workoutId,
            query.baseRevision,
          ).pipe(Effect.mapError(planWriteFailure));
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Workout ${params.workoutId} not found.` });
          }
          return deleted;
        }),
      ),
  );

  const scheduledRunsHandlers = HttpApiBuilder.group(LeveretApi, "scheduledRuns", (group) =>
    group
      .handle("list", ({ query }) =>
        Effect.flatMap(requireFullSession, (session) =>
          scheduledRunList(backend.plan, session.userId, query).pipe(
            Effect.mapError(planReadFailure),
          ),
        ),
      )
      .handle("put", ({ params, payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          scheduleRun(backend.plan, session.userId, params.scheduledRunId, payload).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
      )
      .handle("remove", ({ params, query }) =>
        Effect.flatMap(requireFullSession, (session) =>
          removeScheduledRun(
            backend.plan,
            session.userId,
            params.scheduledRunId,
            query.baseRevision,
          ).pipe(Effect.mapError(planWriteFailure)),
        ),
      )
      .handle("batch", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          applyBatch(backend.plan, session.userId, payload.operations).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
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

  const predictionHandlers = HttpApiBuilder.group(LeveretApi, "prediction", (group) =>
    group.handle("get", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const nowMs = yield* Clock.currentTimeMillis;
        return toPredictionDocument(yield* backend.getPrediction(session.userId, nowMs));
      }),
    ),
  );

  const recordsHandlers = HttpApiBuilder.group(LeveretApi, "records", (group) =>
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

  const shoesHandlers = HttpApiBuilder.group(LeveretApi, "shoes", (group) =>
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

  const routesHandlers = HttpApiBuilder.group(LeveretApi, "routes", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const routes = yield* backend.listRoutes(session.userId);
          const { items, unreadable } = presentList(routes, SavedRoute, identity);
          // The routes have more worth than the speed, so they stay when it does not read.
          const speedMps = yield* backend.plan
            .getPlanContext(session.userId, yield* Clock.currentTimeMillis)
            .pipe(
              Effect.map((context) => context.speedMps),
              Effect.orElseSucceed(() => null),
            );
          return {
            version: RUN_DOCUMENT_VERSION,
            routes: items,
            ...(speedMps === null ? {} : { averageSpeedMps: speedMps }),
            ...unreadable,
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { id = yield* Effect.sync(() => `route_${randomToken(12)}`), ...input } = payload;
          const route = yield* backend
            .createRoute(session.userId, id, input)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          return {
            version: RUN_DOCUMENT_VERSION,
            route,
            ...(route.id === id ? {} : { deduplicated: true }),
          };
        }),
      )
      .handle("snap", ({ payload }) =>
        Effect.andThen(requireFullSession, backend.routing.snap(payload)),
      )
      .handle("elevation", ({ payload }) =>
        Effect.andThen(requireFullSession, backend.routing.elevation(payload)),
      )
      .handle("router", () => Effect.andThen(requireFullSession, backend.routing.status))
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const route = yield* backend
            .updateRoute(session.userId, params.routeId, payload)
            .pipe(Effect.mapError(planWriteFailure));
          return route === null
            ? yield* new NotFoundError({ message: `Route ${params.routeId} not found.` })
            : { version: RUN_DOCUMENT_VERSION, route };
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

  const mapHandlers = HttpApiBuilder.group(LeveretApi, "map", (group) =>
    group.handle("manifest", () =>
      HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(
          HttpServerResponse.setHeader(
            response,
            "cache-control",
            `public, max-age=${MAP_MANIFEST_MAX_AGE}`,
          ),
        ),
      ).pipe(Effect.andThen(backend.tiles.manifest)),
    ),
  );

  const stretchesHandlers = HttpApiBuilder.group(LeveretApi, "stretches", (group) =>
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
          const problem = planInputProblem(payload);
          if (problem !== null) {
            return yield* new BadRequestError({ message: problem });
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const plan = yield* backend
            .putPlan(session.userId, payload, nowMs)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          return {
            version: PLAN_DOCUMENT_VERSION,
            plan,
          };
        }),
      )
      .handle("generate", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          generateRunnerPlan(backend.plan, session.userId, payload.applyToken).pipe(
            Effect.catchTag("@leveret/api/PlanWriteError", planConflict),
          ),
        ),
      ),
  );

  /** An account that waits for its deletion gets no new MCP token. */
  const refuseWhenDeletionScheduled = (
    userId: string,
  ): Effect.Effect<void, BadRequestError | InternalError> =>
    Effect.flatMap(backend.getAccountDeletion(userId), ({ scheduledForMs }) =>
      scheduledForMs === null
        ? Effect.void
        : Effect.fail(
            new BadRequestError({
              message: "An account with a scheduled deletion cannot create MCP tokens.",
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
      .handle("listPasskeys", () =>
        Effect.gen(function* () {
          const { userId } = yield* requireFullSession;
          const passkeys = yield* backend.auth.listPasskeys(userId);
          return { version: PASSKEY_DOCUMENT_VERSION, passkeys: Arr.fromIterable(passkeys) };
        }),
      )
      .handle("addPasskeyOptions", () =>
        Effect.flatMap(requirePasskeyCheck, backend.auth.beginAddPasskey),
      )
      .handle("addPasskey", ({ payload }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requirePasskeyCheck;
          const { challengeId, response } = payload;
          const passkey = yield* backend.auth.completeAddPasskey({
            userId,
            tokenHash,
            challengeId,
            response,
            label: payload.label === undefined ? undefined : yield* passkeyLabel(payload.label),
          });
          return { version: PASSKEY_DOCUMENT_VERSION, passkey };
        }),
      )
      .handle("renamePasskey", ({ params: { passkeyId }, payload }) =>
        Effect.gen(function* () {
          const { userId } = yield* requireFullSession;
          const label = yield* passkeyLabel(payload.label);
          const passkey = yield* backend.auth.renamePasskey({ userId, passkeyId, label });
          return { version: PASSKEY_DOCUMENT_VERSION, passkey };
        }),
      )
      .handle("removePasskey", ({ params: { passkeyId } }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requirePasskeyCheck;
          yield* backend.auth.removePasskey({ userId, tokenHash, passkeyId });
          return { version: PASSKEY_DOCUMENT_VERSION, removedPasskeyId: passkeyId };
        }),
      )
      .handle("exportData", () =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const source = yield* backend.getExportSource(session.userId);
          const files = yield* resolveRunFiles(backend, session.userId, source.objects);
          return toExportDocument(
            source,
            files,
            yield* listArchives(files),
            toIsoDateTime(yield* Clock.currentTimeMillis),
          );
        }),
      )
      .handle("exportArchives", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const files = yield* readRunFiles(backend, session.userId);
          return { version: ACCOUNT_DOCUMENT_VERSION, ...(yield* listArchives(files)) };
        }),
      )
      .handle("exportFiles", ({ query }) =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const archive = yield* openArchive(backend, session.userId, query.archive);
          return HttpServerResponse.stream(
            Stream.tapError(archive.stream, () =>
              Effect.logError("An export archive stopped", { archive: archive.filename }),
            ),
            {
              contentType: "application/zip",
              headers: {
                "cache-control": "private, no-store",
                "content-disposition": `attachment; filename="${archive.filename}"`,
              },
            },
          );
        }),
      )
      .handle("getDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const [state, sessions] = yield* Effect.all([
            backend.getAccountDeletion(session.userId),
            backend.auth.listSessions(session.userId, session.tokenHash),
          ]);
          if (state.scheduledForMs !== null) {
            // A schedule can stop after its write in the store, before it revokes a token that came in between.
            yield* backend.mcpTokens.revokeAll(session.userId);
            yield* restoreAccountDeletion(
              backend.accountsSql,
              session.userId,
              state.scheduledForMs,
              nowMs,
            );
          }
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("scheduleDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const nowMs = yield* Clock.currentTimeMillis;
          const scheduledForMs = nowMs + DELETION_GRACE_PERIOD_MS;
          yield* enqueueAccountDeletion(backend.accountsSql, session.userId, scheduledForMs, nowMs);
          // The clients read a deletion in the store as a complete schedule, so the access ends first.
          yield* backend.auth.revokeNonCurrentSessionsForDeletion(
            session.userId,
            session.tokenHash,
          );
          yield* backend.mcpTokens.revokeAll(session.userId);
          const state = yield* backend.setAccountDeletion(session.userId, scheduledForMs, nowMs);
          // The schedules of two clients share one queue row, and a cancel of the other one can remove it.
          yield* enqueueAccountDeletion(backend.accountsSql, session.userId, scheduledForMs, nowMs);
          // The account can get a new token until the store holds the deletion.
          yield* backend.mcpTokens.revokeAll(session.userId);
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("cancelDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          if (yield* accountPurgeStarted(backend.accountsSql, session.userId)) {
            return yield* new ConflictError({
              message: "The account purge already started. The deletion can no longer change.",
            });
          }
          const state = yield* backend.setAccountDeletion(session.userId, null, nowMs);
          if (state.replacedForMs !== null) {
            yield* dequeueAccountDeletion(backend.accountsSql, session.userId, state.replacedForMs);
          }
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("listMcpTokens", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { tokens, audit } = yield* backend.mcpTokens.list(session.userId);
          return {
            version: MCP_DOCUMENT_VERSION,
            tokens: Arr.fromIterable(tokens),
            audit: Arr.fromIterable(audit),
          };
        }),
      )
      .handle("createMcpToken", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          yield* refuseWhenDeletionScheduled(session.userId);
          const label = Str.trim(payload.label);
          if (label === "") {
            return yield* new BadRequestError({ message: "The token label cannot be empty." });
          }
          yield* requirePasskeyCheck;
          const created = yield* backend.mcpTokens.create(
            session.userId,
            label,
            payload.scopes ?? DEFAULT_MCP_SCOPES,
            payload.id,
          );
          // A schedule after the first check revokes only the tokens that exist at that time.
          yield* refuseWhenDeletionScheduled(session.userId).pipe(
            Effect.tapError(() => backend.mcpTokens.revoke(session.userId, created.token.id)),
          );
          return {
            version: MCP_DOCUMENT_VERSION,
            token: created.token,
            plaintext: created.plaintext,
          };
        }),
      )
      .handle("revokeMcpToken", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const token = yield* backend.mcpTokens.revoke(session.userId, params.tokenId);
          if (token === null) {
            return yield* new NotFoundError({ message: `MCP token ${params.tokenId} not found.` });
          }
          return { version: MCP_DOCUMENT_VERSION, token };
        }),
      ),
  );

  return HttpApiBuilder.layer(LeveretApi).pipe(
    Layer.provide([
      healthHandlers,
      authHandlers,
      importsHandlers,
      runsHandlers,
      preparedRunsHandlers,
      workoutsHandlers,
      scheduledRunsHandlers,
      fitnessHandlers,
      predictionHandlers,
      recordsHandlers,
      shoesHandlers,
      routesHandlers,
      mapHandlers,
      stretchesHandlers,
      settingsHandlers,
      planHandlers,
      accountHandlers,
    ]),
    Layer.provide([sessionAuthLayer, requestDecodingLayer]),
    Layer.merge(bodyLimitLayer),
  );
};

const planNotConfigured = Effect.fail(
  new InternalError({ message: "UserStore backend not configured." }),
);

const unauthenticatedBackend: ApiBackend = {
  plan: {
    listWorkouts: () => planNotConfigured,
    putWorkout: () => planNotConfigured,
    deleteWorkout: () => planNotConfigured,
    listScheduledRuns: () => planNotConfigured,
    applyScheduledRuns: () => planNotConfigured,
    getPlanContext: () => planNotConfigured,
    getPreparedSource: () => planNotConfigured,
    generatePlan: () => planNotConfigured,
    suggestForDay: () => planNotConfigured,
  },
  auth: {
    secureCookie: false,
    limitSignIn: () => Effect.void,
    beginRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginLogin: Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeLogin: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    verifySessionToken: () =>
      Effect.fail(new Unauthorized({ message: "Missing or invalid session." })),
    beginCheck: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeCheck: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listPasskeys: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    renamePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    removePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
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
  openUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  releaseUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  forgetFiles: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getImportRunId: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordWatchRecording: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRuns: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecordingHash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunDocument: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunComparison: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjects: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjectSizes: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getExportSource: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  trashRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getDeleteEffect: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunTrash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  restoreDeletedRun: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  dropExpiredRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getFitnessReport: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPrediction: () =>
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
  updateRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listStretches: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listZoneFillRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRunMetrics: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  putPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setRunWeather: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  accountsSql: {
    query: () =>
      Effect.fail(new AccountsStoreError({ operation: "query", message: "Not configured." })),
    execute: () =>
      Effect.fail(new AccountsStoreError({ operation: "execute", message: "Not configured." })),
    batch: () =>
      Effect.fail(new AccountsStoreError({ operation: "batch", message: "Not configured." })),
  },
  mcpTokens: {
    list: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    create: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revoke: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revokeAll: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    verify: () => Effect.succeed(null),
    recordCall: () => Effect.void,
  },
  weather: noWeather,
  tiles: noMapTiles,
  routing: makeRouteService({ valhalla: null }),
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
