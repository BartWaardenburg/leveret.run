/** Shared session, run document, and plan helpers for HTTP API route groups. */
import { ACCOUNT_DOCUMENT_VERSION, type AccountDeletionStatus } from "@leveret/contract/Account";
import { CurrentSession } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  type InternalError,
  NotFoundError,
  PasskeyCheckRequired,
} from "@leveret/contract/Errors";
import type { PredictionEffect } from "@leveret/contract/Prediction";
import type { RunHalves, RunSampleColumnsDocument, RunStepResult } from "@leveret/contract/Runs";
import type { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import { decodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { decodeRecording } from "@leveret/ingest/RecordingCodec";
import { lackTargets, withRecordedTargets } from "@leveret/ingest/StepTargets";
import { computeRunHalves } from "@leveret/models/efficiency";
import type { RunTrimSampleColumns } from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { isPasskeyCheckValid } from "../auth/sessionLife.ts";
import { describeError } from "../errors/internalError.ts";
import { toPlannedForRun } from "../plan/present.ts";
import type { ComparisonSource } from "../userStore/comparison.ts";
import type {
  OriginalRunSummary,
  PlanWriteError,
  RunDocumentSource,
  StoredAccountDeletionState,
  StoredRun,
} from "../userStore/schema.ts";
import type { ApiBackend } from "./backend.ts";

export const DELETION_GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000;

export const toIsoDateTime = (epochMs: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(epochMs));

/** The `AccountDeletionStatus` document of a deletion state and a session count. */
export const deletionStatus = (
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

export const toContractColumns = (columns: RunTrimSampleColumns): RunSampleColumnsDocument => ({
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

export const exportContentTypeForKey = (objectKey: string, filename: string): string => {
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

export const pickRestoredSummary = (
  saved: OriginalRunSummary | null,
  fallback: OriginalRunSummary,
): OriginalRunSummary => saved ?? fallback;

export const sanitizeDispositionFilename = (filename: string): string => {
  const cleaned = Str.replace(/[^A-Za-z0-9._-]/gu, "_")(Str.trim(filename));
  return cleaned.length > 0 ? cleaned : "run.fit";
};

export const requireFullSession = Effect.filterOrFail(
  CurrentSession,
  (session) => session.scope === "full",
  () =>
    new ForbiddenError({
      message: "Watch-scoped credentials cannot access this endpoint.",
    }),
);

/** The full session, when its last passkey check is recent enough for a sensitive action. */
export const requirePasskeyCheck = Effect.gen(function* () {
  const session = yield* requireFullSession;
  if (!isPasskeyCheckValid(session.passkeyCheckedAt, yield* Clock.currentTimeMillis)) {
    return yield* new PasskeyCheckRequired({
      message: "This action needs a new passkey check.",
    });
  }
  return session;
});

/** The name of a passkey without the spaces around it. */
export const passkeyLabel = (text: string): Effect.Effect<string, BadRequestError> => {
  const label = Str.trim(text);
  return label === ""
    ? Effect.fail(new BadRequestError({ message: "The passkey label cannot be empty." }))
    : Effect.succeed(label);
};

/** The time that a client keeps to start an action after it read the state of the passkey check. */
export const CHECK_MARGIN_MS = 60 * 1000;

/** The keys of a run detail that a run without a plan or without an earlier prediction leaves out. */
export const contextKeys = ({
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
export const requireRunDocument = (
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
export const detailSteps = (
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
export const lastHalves = (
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
export const planReadFailure = (
  error: PlanWriteError | InternalError,
): BadRequestError | InternalError =>
  error._tag === "@leveret/api/PlanWriteError"
    ? new BadRequestError({ message: error.message })
    : error;

/** The HTTP error of a write that the store refuses only for its base, its token or its identifier. */
export const planConflict = ({ message }: PlanWriteError): Effect.Effect<never, ConflictError> =>
  Effect.fail(new ConflictError({ message }));

/** The HTTP error of a plan write that the store refused. */
export const planWriteFailure = (
  error: PlanWriteError | InternalError,
): BadRequestError | ConflictError | InternalError =>
  error._tag === "@leveret/api/PlanWriteError" && error.code === "conflict"
    ? new ConflictError({ message: error.message })
    : planReadFailure(error);
