/**
 * The HTTP API of Leveret. The API Worker serves it, the web application
 * calls it, and `openapi.json` comes from it for the Swift client
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import {
  AuthSessionResponse,
  LogoutResponse,
  PasskeyLoginOptionsResponse,
  PasskeyLoginVerifyRequest,
  PasskeyRegisterOptionsRequest,
  PasskeyRegisterOptionsResponse,
  PasskeyRegisterVerifyRequest,
  SessionAuth,
  SessionInfoResponse,
} from "./Auth.ts";
import { BadRequestError, InternalError, NotFoundError, Unauthorized } from "./Errors.ts";
import { PreparedRuns } from "./PreparedRun.ts";
import {
  FitnessReportDocument,
  ImportFitRequest,
  ImportFitResponse,
  RunDetailDocument,
  RunListDocument,
} from "./Runs.ts";

/** The answer of the health check. */
export const Health = Schema.Struct({ status: Schema.Literal("ok") });

/** The health check of the API Worker. */
export class HealthGroup extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("health", "/health", { success: Health }),
) {}

/** Passkey registration, sign-in, session inspection, and logout endpoints. */
export class AuthGroup extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.post("registerOptions", "/auth/passkey/register/options", {
      payload: PasskeyRegisterOptionsRequest,
      success: PasskeyRegisterOptionsResponse,
      error: [BadRequestError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("registerVerify", "/auth/passkey/register/verify", {
      payload: PasskeyRegisterVerifyRequest,
      success: AuthSessionResponse,
      error: [BadRequestError, Unauthorized, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("loginOptions", "/auth/passkey/login/options", {
      success: PasskeyLoginOptionsResponse,
      error: [BadRequestError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("loginVerify", "/auth/passkey/login/verify", {
      payload: PasskeyLoginVerifyRequest,
      success: AuthSessionResponse,
      error: [BadRequestError, Unauthorized, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("session", "/auth/session", {
      success: SessionInfoResponse,
      error: [Unauthorized, InternalError],
    }).middleware(SessionAuth),
  )
  .add(
    HttpApiEndpoint.post("logout", "/auth/logout", {
      success: LogoutResponse,
      error: [Unauthorized, InternalError],
    }).middleware(SessionAuth),
  ) {}

/** FIT file import endpoints. */
export class ImportsGroup extends HttpApiGroup.make("imports")
  .add(
    HttpApiEndpoint.post("importFit", "/imports/fit", {
      payload: ImportFitRequest,
      success: ImportFitResponse,
      error: [BadRequestError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** Prepared runs and recorded run history endpoints. */
export class RunsGroup extends HttpApiGroup.make("runs")
  .add(
    HttpApiEndpoint.get("next", "/runs/next", {
      success: PreparedRuns,
      error: [InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/runs", {
      success: RunListDocument,
      error: [InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("detail", "/runs/:runId", {
      params: { runId: Schema.NonEmptyString },
      success: RunDetailDocument,
      error: [NotFoundError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

/** Critical power and fitness/fatigue/form report endpoints. */
export class FitnessGroup extends HttpApiGroup.make("fitness")
  .add(
    HttpApiEndpoint.get("report", "/fitness", {
      success: FitnessReportDocument,
      error: [InternalError],
    }),
  )
  .middleware(SessionAuth) {}

export class LeveretApi extends HttpApi.make("LeveretApi")
  .add(HealthGroup)
  .add(AuthGroup)
  .add(ImportsGroup)
  .add(RunsGroup)
  .add(FitnessGroup)
  .annotateMerge(OpenApi.annotations({ title: "Leveret API", version: "0.1.0" })) {}
