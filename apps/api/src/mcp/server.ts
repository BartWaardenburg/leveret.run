/**
 * The MCP endpoint of the API Worker: JSON-RPC 2.0 over Streamable HTTP at
 * `POST /mcp`. An MCP client sends `Authorization: Bearer lvr_mcp_...`. The
 * endpoint answers `initialize`, `ping`, `tools/list`, and `tools/call`, and
 * gives each tool only to a token with its scope. Each tool call adds a row
 * to the audit trail of the token.
 */
import type { InternalError } from "@leveret/contract/Errors";
import type { McpScope } from "@leveret/contract/Mcp";
import { PutTrainingPlanRequest } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { idsKey, planInputProblem, toRunSummary } from "../http/documents.ts";
import type { PlanBackend } from "../plan/service.ts";
import { toPredictionDocument } from "../prediction/document.ts";
import type {
  PlanWriteError,
  PredictionSource,
  StoredFitnessReport,
  StoredPlan,
  StoredPutPlanInput,
  StoredList,
  StoredRun,
} from "../userStore/schema.ts";
import { PLAN_TOOLS, toOutcome } from "./planTools.ts";
import type { McpPrincipal, McpTokenService } from "./tokens.ts";
import { decodeArguments, NoArguments, type ToolDefinition, type ToolOutcome } from "./tool.ts";

/** The MCP protocol revision that the endpoint implements. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** The storage that the MCP tools read and write, scoped by the user of the token. */
interface McpBackend {
  readonly mcpTokens: McpTokenService;
  readonly plan: PlanBackend;
  readonly listRuns: (userId: string) => Effect.Effect<StoredList<StoredRun>, InternalError>;
  readonly getRun: (
    userId: string,
    runId: string,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  readonly getFitnessReport: (userId: string) => Effect.Effect<StoredFitnessReport, InternalError>;
  readonly getPrediction: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<PredictionSource, InternalError>;
  readonly getPlan: (userId: string) => Effect.Effect<StoredPlan | null, InternalError>;
  readonly putPlan: (
    userId: string,
    input: StoredPutPlanInput,
    nowMs: number,
  ) => Effect.Effect<StoredPlan, PlanWriteError | InternalError>;
}

/** JSON-RPC error codes: the standard ones and the server codes of this endpoint. */
const RpcCode = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  unauthorized: -32001,
  forbidden: -32003,
} as const;

const RequestId = Schema.Union([Schema.String, Schema.Finite, Schema.Null]);

type RequestId = typeof RequestId.Type;

const JsonRpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(RequestId),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});

const JsonBody = Schema.fromJsonString(Schema.Unknown);

const ToolCallParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const ListRunsArguments = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
  ),
});

const GetRunArguments = Schema.Struct({ runId: Schema.NonEmptyString });

const isoOf = (epochMs: number): string => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

/** A short run row for lists: no signature, power curve, or source details. */
const runRow = (run: StoredRun): Readonly<Record<string, unknown>> => ({
  id: run.id,
  startedAt: isoOf(run.startedAt),
  title: run.title,
  family: run.family,
  durationSec: run.durationSec,
  distanceM: run.distanceM,
  averagePowerW: run.averagePowerW,
  averageHeartRateBpm: run.averageHeartRateBpm,
  averageSpeedMps: run.averageSpeedMps,
  elevationGainM: run.elevationGainM,
  load: run.load,
  loadBasis: run.loadBasis,
  weather: run.weather,
});

const TOOLS: ReadonlyArray<ToolDefinition<McpBackend>> = [
  {
    name: "list_runs",
    title: "List runs",
    description:
      "Lists the most recent runs, newest first, with distance, duration, power, and load. A loadBasis of other-source means an estimated load.",
    scopes: ["read_runs"],
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Runs to return (20)." },
      },
      additionalProperties: false,
    },
    run: (backend, userId, args) =>
      decodeArguments(ListRunsArguments, args, ({ limit }) =>
        Effect.map(backend.listRuns(userId), ({ items: runs, unreadableIds }) => ({
          ok: true,
          data: {
            runs: Arr.map(Arr.take(runs, limit ?? 20), runRow),
            ...idsKey("unreadableIds", unreadableIds),
          },
        })),
      ),
  },
  {
    name: "get_run",
    title: "Get run",
    description: "Returns the summary and the workout step results of one run.",
    scopes: ["read_runs"],
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string", description: "The id of the run." } },
      required: ["runId"],
      additionalProperties: false,
    },
    run: (backend, userId, args) =>
      decodeArguments(GetRunArguments, args, ({ runId }) =>
        Effect.map(backend.getRun(userId, runId), (run): ToolOutcome =>
          run === null
            ? { ok: false, message: `Run ${runId} not found.` }
            : {
                ok: true,
                data: { run: toRunSummary(run), stepResults: Arr.fromIterable(run.stepResults) },
              },
        ),
      ),
  },
  {
    name: "get_fitness",
    title: "Get fitness",
    description:
      "Returns the latest critical power, the last 42 days of fitness, fatigue, and form, and the CP history.",
    scopes: ["read_runs"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (backend, userId, args) =>
      decodeArguments(NoArguments, args, () =>
        Effect.map(backend.getFitnessReport(userId), (report) => ({
          ok: true,
          data: {
            latestCpWatts: report.latestCpWatts,
            ...(report.latestWPrimeJoules === null
              ? {}
              : { latestWPrimeJoules: report.latestWPrimeJoules }),
            ...(report.powerSource === null ? {} : { powerSource: report.powerSource }),
            series: Arr.takeRight(Arr.fromIterable(report.series), 42),
            cpHistory: Arr.takeRight(Arr.fromIterable(report.cpHistory), 20),
            ...idsKey("unreadableIds", report.unreadableIds),
            ...idsKey("unreadableCpIds", report.unreadableCpIds),
          },
        })),
      ),
  },
  {
    name: "get_plan",
    title: "Get plan",
    description: "Returns the training plan: the goal race, the block weeks, and the adaptations.",
    scopes: ["read_plan"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (backend, userId, args) =>
      decodeArguments(NoArguments, args, () =>
        Effect.map(backend.getPlan(userId), (plan) => ({ ok: true, data: { plan } })),
      ),
  },
  {
    name: "get_prediction",
    title: "Get prediction",
    description:
      "Returns the predicted race times with their ranges, the goal race, the history, and the back-test on earlier races. A refusal gives the reason when there is no prediction.",
    // The document holds the goal of the plan, and critical power and race times from the runs.
    scopes: ["read_runs", "read_plan"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (backend, userId, args) =>
      decodeArguments(NoArguments, args, () =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const source = yield* backend.getPrediction(userId, nowMs);
          return { ok: true, data: toPredictionDocument(source) };
        }),
      ),
  },
  {
    name: "update_plan",
    title: "Update plan",
    description:
      "Replaces the training plan. Send the full plan: goalRace (or null), blockWeeks, and adaptations. Send the revision that you read as baseRevision, so a change of another client is not lost.",
    scopes: ["write_plan"],
    inputSchema: {
      type: "object",
      properties: {
        goalRace: { type: ["object", "null"] },
        blockWeeks: { type: "array", items: { type: "object" } },
        adaptations: { type: "array", items: { type: "object" } },
        baseRevision: { type: "integer", minimum: 1 },
      },
      required: ["goalRace", "blockWeeks", "adaptations"],
    },
    run: (backend, userId, args) =>
      decodeArguments(PutTrainingPlanRequest, args, (plan) =>
        Effect.gen(function* () {
          const problem = planInputProblem(plan);
          if (problem !== null) {
            return { ok: false, message: problem };
          }
          const nowMs = yield* Clock.currentTimeMillis;
          return yield* toOutcome(
            Effect.map(backend.putPlan(userId, plan, nowMs), (saved) => ({ plan: saved })),
          );
        }),
      ),
  },
  ...PLAN_TOOLS,
];

/** The scopes of a tool that the token does not have. */
const missingScopes = (
  principal: McpPrincipal,
  tool: ToolDefinition<McpBackend>,
): ReadonlyArray<McpScope> => Arr.difference(tool.scopes, principal.scopes);

const reply = (
  status: number,
  body: Readonly<Record<string, unknown>>,
  headers: Readonly<Record<string, string>> = {},
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, { status, headers }).pipe(Effect.orDie);

const rpcResult = (
  id: RequestId,
  result: unknown,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  reply(200, { jsonrpc: "2.0", id, result });

const rpcError = (
  status: number,
  id: RequestId,
  code: number,
  message: string,
  headers: Readonly<Record<string, string>> = {},
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  reply(status, { jsonrpc: "2.0", id, error: { code, message } }, headers);

const UNAUTHORIZED_HEADERS = { "www-authenticate": 'Bearer realm="leveret-mcp"' };

const bearerToken = (header: string | undefined): string | null => {
  if (header === undefined) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/iu.exec(Str.trim(header));
  return match?.[1] ?? null;
};

const toolResult = (outcome: ToolOutcome): Effect.Effect<Readonly<Record<string, unknown>>> =>
  outcome.ok
    ? Schema.encodeUnknownEffect(JsonBody)(outcome.data).pipe(
        Effect.orDie,
        Effect.map((text) => ({
          content: [{ type: "text", text }],
          structuredContent: outcome.data,
          isError: false,
        })),
      )
    : Effect.succeed({ content: [{ type: "text", text: outcome.message }], isError: true });

const callTool = (
  backend: McpBackend,
  principal: McpPrincipal,
  id: RequestId,
  params: unknown,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(ToolCallParams)(params);
    if (Option.isNone(decoded)) {
      return yield* rpcError(400, id, RpcCode.invalidParams, "tools/call needs a tool name.");
    }
    const { name } = decoded.value;
    const tool = Arr.findFirst(TOOLS, (candidate) => candidate.name === name);
    if (Option.isNone(tool)) {
      return yield* rpcError(400, id, RpcCode.invalidParams, `Unknown tool: ${name}.`);
    }
    const missing = missingScopes(principal, tool.value);
    if (missing.length > 0) {
      yield* backend.mcpTokens.recordCall(principal, name, "denied").pipe(Effect.ignore);
      return yield* rpcError(
        403,
        id,
        RpcCode.forbidden,
        `The token lacks the ${Arr.join(missing, " and ")} scope for ${name}.`,
      );
    }
    const outcome = yield* tool.value
      .run(backend, principal.userId, decoded.value.arguments ?? {})
      .pipe(
        Effect.catch((error) => Effect.succeed<ToolOutcome>({ ok: false, message: error.message })),
      );
    yield* backend.mcpTokens
      .recordCall(principal, name, outcome.ok ? "ok" : "error")
      .pipe(Effect.ignore);
    return yield* rpcResult(id, yield* toolResult(outcome));
  });

const dispatch = (
  backend: McpBackend,
  principal: McpPrincipal,
  id: RequestId,
  method: string,
  params: unknown,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "leveret", title: "Leveret", version: "0.1.0" },
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: Arr.map(
          Arr.filter(TOOLS, (tool) => missingScopes(principal, tool).length === 0),
          (tool) => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }),
        ),
      });
    case "tools/call":
      return callTool(backend, principal, id, params);
    default:
      return rpcError(404, id, RpcCode.methodNotFound, `Unknown method: ${method}.`);
  }
};

/** Handles one `POST /mcp` request: authentication, JSON-RPC decoding, and the method. */
const handleMcpRequest = (
  backend: McpBackend,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = bearerToken(request.headers["authorization"]);
    if (token === null) {
      return yield* rpcError(
        401,
        null,
        RpcCode.unauthorized,
        "Send an MCP token as Authorization: Bearer lvr_mcp_...",
        UNAUTHORIZED_HEADERS,
      );
    }
    const verified = yield* Effect.result(backend.mcpTokens.verify(token));
    if (verified._tag === "Failure") {
      return yield* rpcError(500, null, RpcCode.internalError, "The token check failed.");
    }
    const principal = verified.success;
    if (principal === null) {
      return yield* rpcError(
        401,
        null,
        RpcCode.unauthorized,
        "The MCP token is unknown or revoked.",
        UNAUTHORIZED_HEADERS,
      );
    }
    const readText = yield* Effect.result(request.text);
    if (readText._tag === "Failure") {
      if (
        HttpServerError.isHttpServerError(readText.failure) &&
        readText.failure.reason._tag === "RequestParseError" &&
        readText.failure.reason.reason === "BodyTooLarge"
      ) {
        return yield* rpcError(413, null, RpcCode.invalidRequest, "The request body is too large.");
      }
      return yield* rpcError(400, null, RpcCode.parseError, "The body is not JSON.");
    }
    const text = readText.success;
    const body = Schema.decodeOption(JsonBody)(text);
    if (Option.isNone(body)) {
      return yield* rpcError(400, null, RpcCode.parseError, "The body is not JSON.");
    }
    if (Arr.isArray(body.value)) {
      return yield* rpcError(
        400,
        null,
        RpcCode.invalidRequest,
        "Batch requests are not supported.",
      );
    }
    const message = Schema.decodeUnknownOption(JsonRpcRequest)(body.value);
    if (Option.isNone(message)) {
      return yield* rpcError(
        400,
        null,
        RpcCode.invalidRequest,
        "The body is not a JSON-RPC 2.0 request.",
      );
    }
    if (message.value.id === undefined) {
      return HttpServerResponse.empty({ status: 202 });
    }
    return yield* dispatch(
      backend,
      principal,
      message.value.id,
      message.value.method,
      message.value.params,
    );
  });

/** The `/mcp` routes: JSON-RPC over `POST`, and `405` for the optional `GET` stream. */
export const mcpRoutes = (backend: McpBackend): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  Layer.mergeAll(
    HttpRouter.add("POST", "/mcp", handleMcpRequest(backend)),
    HttpRouter.add(
      "GET",
      "/mcp",
      Effect.succeed(HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } })),
    ),
  );
