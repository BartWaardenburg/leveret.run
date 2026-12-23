/**
 * The HTTP API of Leveret. The API Worker serves it, the web application
 * calls it, and `openapi.json` comes from it for the Swift client
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import {
  AccountDeletionStatus,
  AccountExportDocument,
  AccountSessionsDocument,
  RevokeSessionResponse,
} from "./Account.ts";
import { ExportArchivesDocument } from "./AccountExport.ts";
import {
  AuthSessionResponse,
  LogoutResponse,
  AccountPasskeyResponse,
  AccountPasskeysDocument,
  AddPasskeyOptionsResponse,
  AddPasskeyRequest,
  PasskeyCheckOptionsResponse,
  PasskeyCheckStatus,
  PasskeyCheckVerifyRequest,
  PasskeyCheckVerifyResponse,
  PasskeyLoginOptionsResponse,
  PasskeyLoginVerifyRequest,
  PasskeyRegisterOptionsRequest,
  PasskeyRegisterOptionsResponse,
  PasskeyRegisterVerifyRequest,
  RemovePasskeyResponse,
  RenamePasskeyRequest,
  SessionAuth,
  SessionInfoResponse,
  WatchClaimRequest,
  WatchClaimResponse,
  WatchCodeRequest,
  WatchCodeResponse,
  WatchPollRequest,
  WatchPollResponse,
} from "./Auth.ts";
import { swiftReadableDocument } from "./DocumentTransform.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PasskeyCheckRequired,
  PayloadTooLargeNoContent,
  PlanRefusedError,
  TooManyRequestsError,
  Unauthorized,
} from "./Errors.ts";
import {
  GeneratePlanRequest,
  GeneratePlanResponse,
  TodaySuggestionDocument,
  TodaySuggestionRequest,
} from "./Generation.ts";
import {
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  McpTokensDocument,
  RevokeMcpTokenResponse,
} from "./Mcp.ts";
import { MapManifest } from "./Maps.ts";
import { PutTrainingPlanRequest, TrainingPlanDocument } from "./Plan.ts";
import { PredictionDocument } from "./Prediction.ts";
import { PreparedRuns } from "./PreparedRun.ts";
import { PreparedRunSet } from "./PreparedRunV2.ts";
import { UploadRecordingReceipt, UploadRecordingRequest } from "./Recording.ts";
import { RecordsDocument } from "./Records.ts";
import {
  RouteElevationRequest,
  RouteElevationResponse,
  RouterStatus,
  SnapRouteRequest,
  SnapRouteResponse,
} from "./Routing.ts";
import {
  CreateRouteRequest,
  DeleteRouteResponse,
  RouteListDocument,
  RouteResponse,
  UpdateRouteRequest,
} from "./Routes.ts";
import {
  DeleteRunResponse,
  FitnessReportDocument,
  ImportFitRequest,
  ImportFitResponse,
  ImportStravaRequest,
  ImportStravaResponse,
  PurgeRunsResponse,
  RestoreRunResponse,
  RunComparisonDocument,
  RunDeleteEffect,
  RunDetailDocument,
  RunListDocument,
  RunTrashDocument,
  TrimRunRequest,
  UpdateRunRequest,
  UpdateRunResponse,
} from "./Runs.ts";
import {
  DeleteScheduledRunResponse,
  PutScheduledRunRequest,
  ScheduledRunBatchRequest,
  ScheduledRunBatchResponse,
  ScheduledRunListDocument,
  ScheduledRunResponse,
} from "./ScheduledRuns.ts";
import { SettingsDocument, UpdateSettingsRequest } from "./Settings.ts";
import { CreateShoeRequest, ShoeListDocument, ShoeResponse, UpdateShoeRequest } from "./Shoes.ts";
import {
  CreateStretchRequest,
  DeleteStretchResponse,
  StretchListDocument,
  StretchResponse,
  UpdateStretchRequest,
} from "./Stretches.ts";
import {
  DeleteWorkoutResponse,
  EntityId,
  IsoDate,
  PutWorkoutRequest,
  WorkoutCatalogueDocument,
  WorkoutListDocument,
  WorkoutResponse,
} from "./Workouts.ts";

/** The answer of the health check. */
export const Health = Schema.Struct({ status: Schema.Literal("ok") });

/** The health check of the API Worker. */
export class HealthGroup extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("health", "/health", { success: Health }),
) {}

/** Passkey registration, sign-in, passkey check, session inspection, and logout endpoints. */
export class AuthGroup extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.post("registerOptions", "/auth/passkey/register/options", {
      payload: PasskeyRegisterOptionsRequest,
      success: PasskeyRegisterOptionsResponse,
      error: [BadRequestError, PayloadTooLargeNoContent, TooManyRequestsError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("registerVerify", "/auth/passkey/register/verify", {
      payload: PasskeyRegisterVerifyRequest,
      success: AuthSessionResponse,
      error: [
        BadRequestError,
        Unauthorized,
        PayloadTooLargeNoContent,
        TooManyRequestsError,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post("loginOptions", "/auth/passkey/login/options", {
      success: PasskeyLoginOptionsResponse,
      error: [BadRequestError, TooManyRequestsError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("loginVerify", "/auth/passkey/login/verify", {
      payload: PasskeyLoginVerifyRequest,
      success: AuthSessionResponse,
      error: [
        BadRequestError,
        Unauthorized,
        PayloadTooLargeNoContent,
        TooManyRequestsError,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("session", "/auth/session", {
      success: SessionInfoResponse,
      error: [Unauthorized, ForbiddenError, InternalError],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.get("checkStatus", "/auth/passkey/check", {
      success: PasskeyCheckStatus,
      error: [Unauthorized, ForbiddenError, InternalError],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("checkOptions", "/auth/passkey/check/options", {
      success: PasskeyCheckOptionsResponse,
      error: [Unauthorized, ForbiddenError, TooManyRequestsError, InternalError],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("checkVerify", "/auth/passkey/check/verify", {
      payload: PasskeyCheckVerifyRequest,
      success: PasskeyCheckVerifyResponse,
      error: [
        BadRequestError,
        Unauthorized,
        ForbiddenError,
        PayloadTooLargeNoContent,
        TooManyRequestsError,
        InternalError,
      ],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("logout", "/auth/logout", {
      success: LogoutResponse,
      error: [Unauthorized, ForbiddenError, InternalError],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("watchCode", "/auth/watch/code", {
      payload: WatchCodeRequest,
      success: WatchCodeResponse,
      error: [BadRequestError, PayloadTooLargeNoContent, TooManyRequestsError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("watchClaim", "/auth/watch/claim", {
      payload: WatchClaimRequest,
      success: WatchClaimResponse,
      error: [
        BadRequestError,
        Unauthorized,
        ForbiddenError,
        PayloadTooLargeNoContent,
        TooManyRequestsError,
        InternalError,
      ],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("watchPoll", "/auth/watch/poll", {
      payload: WatchPollRequest,
      success: WatchPollResponse,
      error: [BadRequestError, Unauthorized, PayloadTooLargeNoContent, InternalError],
    }),
  ) {}

/** FIT file and Strava export import endpoints. */
export class ImportsGroup extends HttpApiGroup.make("imports")
  .add(
    HttpApiEndpoint.post("importFit", "/imports/fit", {
      payload: ImportFitRequest,
      success: ImportFitResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("importStrava", "/imports/strava", {
      payload: ImportStravaRequest,
      success: ImportStravaResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** The change number of an item in the query of a request without a body. */
const ChangeSeqFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

/** Prepared runs and recorded run history endpoints. */
export class RunsGroup extends HttpApiGroup.make("runs")
  .add(
    HttpApiEndpoint.get("next", "/runs/next", {
      success: PreparedRuns,
      error: [InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.put("uploadRecording", "/runs/:runId/recording", {
      params: { runId: Schema.NonEmptyString },
      payload: UploadRecordingRequest,
      success: UploadRecordingReceipt,
      error: [BadRequestError, ConflictError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/runs", {
      success: RunListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("detail", "/runs/:runId", {
      params: { runId: Schema.NonEmptyString },
      success: RunDetailDocument,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .add(
    /** The earlier runs that compare with a run, without their samples. */
    HttpApiEndpoint.get("comparison", "/runs/:runId/comparison", {
      params: { runId: Schema.NonEmptyString },
      success: RunComparisonDocument,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/runs/:runId", {
      params: { runId: Schema.NonEmptyString },
      payload: UpdateRunRequest,
      success: UpdateRunResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/runs/:runId", {
      params: { runId: Schema.NonEmptyString },
      /** The number of the run that the runner saw. Another stored number conflicts. An older client sends none. */
      query: { baseChangeSeq: Schema.optionalKey(ChangeSeqFromString) },
      success: DeleteRunResponse,
      error: [BadRequestError, ForbiddenError, NotFoundError, ConflictError, InternalError],
    }),
  )
  .add(
    /** What a delete of the run changes. It writes nothing. */
    HttpApiEndpoint.get("deleteEffect", "/runs/:runId/delete-effect", {
      params: { runId: Schema.NonEmptyString },
      success: RunDeleteEffect,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("trash", "/trash/runs", {
      success: RunTrashDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    /**
     * Brings a deleted run back. A repeat gives the same run. A run that was
     * imported again conflicts, and so does the number of an earlier delete.
     */
    HttpApiEndpoint.post("restoreDeleted", "/trash/runs/:runId/restore", {
      params: { runId: Schema.NonEmptyString },
      query: { baseChangeSeq: ChangeSeqFromString },
      success: RestoreRunResponse,
      error: [BadRequestError, ForbiddenError, NotFoundError, ConflictError, InternalError],
    }),
  )
  .add(
    /** Removes the deleted runs whose time in the trash is over, with their files. */
    HttpApiEndpoint.post("purgeDeleted", "/trash/runs/purge", {
      success: PurgeRunsResponse,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("trim", "/runs/:runId/trim", {
      params: { runId: Schema.NonEmptyString },
      payload: TrimRunRequest,
      success: RunDetailDocument,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post("restore", "/runs/:runId/restore", {
      params: { runId: Schema.NonEmptyString },
      /** The number is in the query, because an older client sends no body. Another stored number conflicts. */
      query: { baseChangeSeq: Schema.optionalKey(ChangeSeqFromString) },
      success: RunDetailDocument,
      error: [BadRequestError, ForbiddenError, NotFoundError, ConflictError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("export", "/runs/:runId/export", {
      params: { runId: Schema.NonEmptyString },
      success: Schema.Uint8Array.pipe(
        HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }),
      ),
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** The prepared runs of the next days with their routes, for a full session or a watch. */
export class PreparedRunsGroup extends HttpApiGroup.make("preparedRuns")
  .add(
    HttpApiEndpoint.get("list", "/prepared-runs", {
      success: PreparedRunSet,
      error: [InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** The revision in a query, as the text of a whole number from 1. */
const RevisionFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
);

/** Saved workouts and the workout catalogue. */
export class WorkoutsGroup extends HttpApiGroup.make("workouts")
  .add(
    HttpApiEndpoint.get("list", "/workouts", {
      success: WorkoutListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("catalogue", "/workouts/catalogue", {
      success: WorkoutCatalogueDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("today", "/workouts/today", {
      payload: TodaySuggestionRequest,
      success: TodaySuggestionDocument,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.put("put", "/workouts/:workoutId", {
      params: { workoutId: EntityId },
      payload: PutWorkoutRequest,
      success: WorkoutResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/workouts/:workoutId", {
      params: { workoutId: EntityId },
      query: { baseRevision: RevisionFromString },
      success: DeleteWorkoutResponse,
      error: [BadRequestError, ForbiddenError, NotFoundError, ConflictError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** The runs that the runner planned. */
export class ScheduledRunsGroup extends HttpApiGroup.make("scheduledRuns")
  .add(
    HttpApiEndpoint.get("list", "/scheduled-runs", {
      query: { from: IsoDate, to: IsoDate },
      success: ScheduledRunListDocument,
      error: [BadRequestError, ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.put("put", "/scheduled-runs/:scheduledRunId", {
      params: { scheduledRunId: EntityId },
      payload: PutScheduledRunRequest,
      success: ScheduledRunResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/scheduled-runs/:scheduledRunId", {
      params: { scheduledRunId: EntityId },
      query: { baseRevision: RevisionFromString },
      success: DeleteScheduledRunResponse,
      error: [BadRequestError, ForbiddenError, ConflictError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("batch", "/scheduled-runs/batch", {
      payload: ScheduledRunBatchRequest,
      success: ScheduledRunBatchResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .middleware(SessionAuth) {}

/** Critical power and fitness/fatigue/form report endpoints. */
export class FitnessGroup extends HttpApiGroup.make("fitness")
  .add(
    HttpApiEndpoint.get("report", "/fitness", {
      success: FitnessReportDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** The race prediction of the runner. */
export class PredictionGroup extends HttpApiGroup.make("prediction")
  .add(
    HttpApiEndpoint.get("get", "/prediction", {
      success: PredictionDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** Best Efforts records endpoints. */
export class RecordsGroup extends HttpApiGroup.make("records")
  .add(
    HttpApiEndpoint.get("list", "/records", {
      success: RecordsDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** Shoe garage and mileage tracking endpoints. */
export class ShoesGroup extends HttpApiGroup.make("shoes")
  .add(
    HttpApiEndpoint.get("list", "/shoes", {
      success: ShoeListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/shoes", {
      payload: CreateShoeRequest,
      success: ShoeResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/shoes/:shoeId", {
      params: { shoeId: Schema.NonEmptyString },
      payload: UpdateShoeRequest,
      success: ShoeResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .middleware(SessionAuth) {}

/** Saved GPX routes endpoints. */
export class RoutesGroup extends HttpApiGroup.make("routes")
  .add(
    HttpApiEndpoint.get("list", "/routes", {
      success: RouteListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/routes", {
      payload: CreateRouteRequest,
      success: RouteResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post("snap", "/routes/snap", {
      payload: SnapRouteRequest,
      success: SnapRouteResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("elevation", "/routes/elevation", {
      payload: RouteElevationRequest,
      success: RouteElevationResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("router", "/routes/router", {
      success: RouterStatus,
      error: [BadRequestError, ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/routes/:routeId", {
      params: { routeId: Schema.NonEmptyString },
      payload: UpdateRouteRequest,
      success: RouteResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/routes/:routeId", {
      params: { routeId: Schema.NonEmptyString },
      success: DeleteRouteResponse,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/**
 * The base map manifest. It needs no session: the tiles hold public
 * OpenStreetMap data and no user data.
 */
export class MapGroup extends HttpApiGroup.make("map").add(
  HttpApiEndpoint.get("manifest", "/map/manifest", {
    success: MapManifest,
    error: [InternalError],
  }),
) {}

/** Personal Stretches endpoints. */
export class StretchesGroup extends HttpApiGroup.make("stretches")
  .add(
    HttpApiEndpoint.get("list", "/stretches", {
      success: StretchListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/stretches", {
      payload: CreateStretchRequest,
      success: StretchResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/stretches/:stretchId", {
      params: { stretchId: Schema.NonEmptyString },
      payload: UpdateStretchRequest,
      success: StretchResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/stretches/:stretchId", {
      params: { stretchId: Schema.NonEmptyString },
      query: { baseChangeSeq: Schema.optionalKey(ChangeSeqFromString) },
      success: DeleteStretchResponse,
      error: [BadRequestError, ForbiddenError, NotFoundError, ConflictError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** Per-user preferences and CP mode endpoints. */
export class SettingsGroup extends HttpApiGroup.make("settings")
  .add(
    HttpApiEndpoint.get("get", "/settings", {
      success: SettingsDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/settings", {
      payload: UpdateSettingsRequest,
      success: SettingsDocument,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .middleware(SessionAuth) {}

/** The training plan and its generation. */
export class PlanGroup extends HttpApiGroup.make("plan")
  .add(
    HttpApiEndpoint.get("get", "/plan", {
      success: TrainingPlanDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.put("put", "/plan", {
      payload: PutTrainingPlanRequest,
      success: TrainingPlanDocument,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post("generate", "/plan/generate", {
      payload: GeneratePlanRequest,
      success: GeneratePlanResponse,
      error: [
        BadRequestError,
        PlanRefusedError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .middleware(SessionAuth) {}

const ArchiveIndexFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

/**
 * Account lifecycle endpoints: active sessions, passkeys, data export,
 * scheduled deletion, and MCP access tokens.
 */
export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("sessions", "/account/sessions", {
      success: AccountSessionsDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.delete("revokeSession", "/account/sessions/:sessionId", {
      params: { sessionId: Schema.NonEmptyString },
      success: RevokeSessionResponse,
      error: [BadRequestError, ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("listPasskeys", "/account/passkeys", {
      success: AccountPasskeysDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("addPasskeyOptions", "/account/passkeys/options", {
      success: AddPasskeyOptionsResponse,
      error: [ForbiddenError, PasskeyCheckRequired, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("addPasskey", "/account/passkeys", {
      payload: AddPasskeyRequest,
      success: AccountPasskeyResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        PasskeyCheckRequired,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.patch("renamePasskey", "/account/passkeys/:passkeyId", {
      params: { passkeyId: Schema.NonEmptyString },
      payload: RenamePasskeyRequest,
      success: AccountPasskeyResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("removePasskey", "/account/passkeys/:passkeyId", {
      params: { passkeyId: Schema.NonEmptyString },
      success: RemovePasskeyResponse,
      error: [ForbiddenError, PasskeyCheckRequired, NotFoundError, ConflictError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("exportData", "/account/export", {
      success: AccountExportDocument,
      error: [ForbiddenError, PasskeyCheckRequired, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("exportArchives", "/account/export/archives", {
      success: ExportArchivesDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("exportFiles", "/account/export/files", {
      query: { archive: ArchiveIndexFromString },
      success: HttpApiSchema.StreamUint8Array({ contentType: "application/zip" }),
      error: [BadRequestError, ForbiddenError, PasskeyCheckRequired, NotFoundError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("getDeletion", "/account/deletion", {
      success: AccountDeletionStatus,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("scheduleDeletion", "/account/deletion", {
      success: AccountDeletionStatus,
      error: [ConflictError, ForbiddenError, PasskeyCheckRequired, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.delete("cancelDeletion", "/account/deletion", {
      success: AccountDeletionStatus,
      error: [ConflictError, ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("listMcpTokens", "/account/mcp-tokens", {
      success: McpTokensDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("createMcpToken", "/account/mcp-tokens", {
      payload: CreateMcpTokenRequest,
      success: CreateMcpTokenResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        PasskeyCheckRequired,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("revokeMcpToken", "/account/mcp-tokens/:tokenId", {
      params: { tokenId: Schema.NonEmptyString },
      success: RevokeMcpTokenResponse,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/**
 * Gives a request that does not decode the body of a `BadRequestError` with
 * status 400, on each endpoint. It declares no error, because an endpoint that
 * reads no input cannot give one.
 */
export class RequestDecoding extends HttpApiMiddleware.Service<RequestDecoding>()(
  "@leveret/contract/RequestDecoding",
) {}

/** The complete API of the Worker. */
export class LeveretApi extends HttpApi.make("LeveretApi")
  .add(HealthGroup)
  .add(AuthGroup)
  .add(ImportsGroup)
  .add(RunsGroup)
  .add(PreparedRunsGroup)
  .add(WorkoutsGroup)
  .add(ScheduledRunsGroup)
  .add(FitnessGroup)
  .add(PredictionGroup)
  .add(RecordsGroup)
  .add(ShoesGroup)
  .add(RoutesGroup)
  .add(MapGroup)
  .add(StretchesGroup)
  .add(SettingsGroup)
  .add(PlanGroup)
  .add(AccountGroup)
  .middleware(RequestDecoding)
  .annotateMerge(
    OpenApi.annotations({
      title: "Leveret API",
      version: "0.1.0",
      transform: swiftReadableDocument,
    }),
  ) {}
