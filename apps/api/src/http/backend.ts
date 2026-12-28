/** Backend interface for the API routes, injected by `worker.ts` or tests. */
import type { InternalError } from "@leveret/contract/Errors";
import type { RunDeleteEffect, RunTrashItem, RunWeather } from "@leveret/contract/Runs";
import type * as Effect from "effect/Effect";
import type { PasskeyAuthService } from "../auth/service.ts";
import type { AccountsSql } from "../auth/store.ts";
import type { RoutePackService } from "../maps/routePack/service.ts";
import type { McpTokenService } from "../mcp/tokens.ts";
import type { PlanBackend } from "../plan/service.ts";
import type { RouteService } from "../routing/service.ts";
import type { ComparisonSource } from "../userStore/comparison.ts";
import type { UploadFile } from "../userStore/runFiles.ts";
import type { StoredRunObjects } from "../userStore/runObjects.ts";
import type {
  DeletedRunIdError,
  DeleteEntityResult,
  ExportSource,
  PlanWriteError,
  PredictionSource,
  PurgedRuns,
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
import type { ZoneFill, ZoneFillPlan } from "../userStore/zoneFill.ts";
import type { WeatherLookup } from "../weather/WeatherKit.ts";
import type { TileBackend } from "./tileRoutes.ts";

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
  /** Builds `LRP1` watch route packs from the map tiles. */
  readonly routePack: RoutePackService;
  /** The route snapping, the elevation of a line, and the state of the router. */
  readonly routing: RouteService;
}

/** The store-backed members of `ApiBackend`, including `plan`. */
export type StoreBackend = Pick<
  ApiBackend,
  | "plan"
  | "openUpload"
  | "releaseUpload"
  | "forgetFiles"
  | "getImportRunId"
  | "recordRun"
  | "recordWatchRecording"
  | "listRuns"
  | "getRun"
  | "getRecordingHash"
  | "getRunDocument"
  | "getRunComparison"
  | "listRunObjects"
  | "getExportSource"
  | "updateRun"
  | "trashRun"
  | "getDeleteEffect"
  | "getRunTrash"
  | "restoreDeletedRun"
  | "dropExpiredRuns"
  | "getFitnessReport"
  | "getPrediction"
  | "getRecords"
  | "listShoes"
  | "createShoe"
  | "updateShoe"
  | "listRoutes"
  | "createRoute"
  | "updateRoute"
  | "deleteRoute"
  | "listStretches"
  | "createStretch"
  | "updateStretch"
  | "deleteStretch"
  | "getSettings"
  | "listZoneFillRuns"
  | "updateSettings"
  | "updateRunMetrics"
  | "getPlan"
  | "putPlan"
  | "getAccountDeletion"
  | "setAccountDeletion"
  | "setRunWeather"
>;
