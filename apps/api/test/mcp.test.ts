import { maxBodyBytes } from "@leveret/contract/BodyLimit";
import { McpScope } from "@leveret/contract/Mcp";
import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { DatabaseSync } from "node:sqlite";
import { makeApiRoutes } from "../src/http/routes.ts";
import { MCP_PROTOCOL_VERSION, mcpRoutes } from "../src/mcp/server.ts";
import { updateSettings } from "../src/userStore/entities.ts";
import { listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { recordRun } from "../src/userStore/store.ts";
import { accountBackendParts, makeAccountsSql, openAccountsDb } from "./support/accounts.ts";
import { repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";

const RUN_START_MS = Date.UTC(2026, 11, 1, 8);

interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

const CreatedToken = Schema.Struct({
  plaintext: Schema.String,
  token: Schema.Struct({ id: Schema.String, prefix: Schema.String }),
});

const ToolNames = Schema.Struct({
  result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
});

const ToolSchemas = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        inputSchema: Schema.StructWithRest(
          Schema.Struct({ $defs: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
          [Schema.Record(Schema.String, Schema.Unknown)],
        ),
      }),
    ),
  }),
});

const Json = Schema.fromJsonString(Schema.Unknown);
const toJson = (value: unknown): Effect.Effect<string> =>
  Effect.orDie(Schema.encodeUnknownEffect(Json)(value));
const fromJson = Schema.decodeEffect(Json);

const setup = Effect.gen(function* () {
  const userDb = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (opened) => Effect.sync(() => opened.close()),
  );
  const userSql = makeMemorySql(userDb);
  const accountsSql = makeAccountsSql(yield* openAccountsDb);
  yield* accountsSql.execute("INSERT INTO users (id, created_at) VALUES ('user-1', 1)");
  yield* recordRun(userSql, {
    id: "run-1",
    sourceId: "fit:mcp:1",
    filename: "tempo.fit",
    startedAt: RUN_START_MS,
    durationSec: 1800,
    distanceM: 6000,
    averagePowerW: 270,
    maxPowerW: 320,
    averageHeartRateBpm: 152,
    maxHeartRateBpm: 168,
    averageSpeedMps: 3.33,
    averageCadenceSpm: 178,
    elevationGainM: 12,
    strydCpWatts: null,
    signature64: {
      paceSecPerKm: Array.from({ length: 64 }, () => 300),
      heartRateBpm: Array.from({ length: 64 }, () => 152),
    },
    bestPowers: [{ durationSec: 300, watts: 290 }],
    bestEfforts: [],
    powerW: Array.from({ length: 1800 }, () => 270),
    sampleObjectKey: "user-1/runs/run-1/s.bin",
    sampleSha256: "s",
    originalObjectKey: "user-1/runs/run-1/o.fit",
    originalSha256: "o",
  });
  const backend = makeSqliteBackend(userSql, undefined, accountBackendParts(accountsSql));
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(makeApiRoutes(backend), mcpRoutes(backend)).pipe(
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

  const send = (
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
    body?: string,
  ): Effect.Effect<Reply> =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.handler(
          new Request(`http://localhost${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body }),
          }),
        ),
      );
      const text = yield* Effect.promise(() => response.text());
      const parsed = text === "" ? null : yield* Effect.orDie(fromJson(text));
      return { status: response.status, headers: response.headers, body: parsed };
    });

  const account = (method: string, path: string, body?: unknown): Effect.Effect<Reply> =>
    Effect.flatMap(body === undefined ? Effect.undefined : toJson(body), (text) =>
      send(
        method,
        path,
        { authorization: "Bearer full-token", "content-type": "application/json" },
        text,
      ),
    );

  const rpc = (token: string, body: unknown): Effect.Effect<Reply> =>
    Effect.flatMap(typeof body === "string" ? Effect.succeed(body) : toJson(body), (text) =>
      send(
        "POST",
        "/mcp",
        {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        text,
      ),
    );

  const createToken = (body: unknown) =>
    Effect.gen(function* () {
      const reply = yield* account("POST", "/account/mcp-tokens", body);
      expect(reply.status).toBe(200);
      return yield* Schema.decodeUnknownEffect(CreatedToken)(reply.body);
    });

  return { accountsSql, userSql, send, account, rpc, createToken };
});

const callTool = (name: string, args: unknown = {}, id: number = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

const PLAN = { goalRace: null, blockWeeks: [], adaptations: [] };

const scoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>): Effect.Effect<A, E> =>
  Effect.scoped(effect);

describe("MCP token lifecycle", () => {
  it.effect("returns the plaintext once and stores only the hash and a masked prefix", () =>
    scoped(
      Effect.gen(function* () {
        const { accountsSql, account, createToken } = yield* setup;
        expect((yield* account("GET", "/account/mcp-tokens")).body).toEqual({
          version: 1,
          tokens: [],
          audit: [],
        });

        const created = yield* createToken({ label: "  Desk  " });
        expect(created.plaintext).toMatch(/^lvr_mcp_[0-9a-f]{32}$/u);
        expect(created.token.prefix).toBe(Str.slice(0, 12)(created.plaintext));

        const rows = yield* accountsSql.query("SELECT * FROM mcp_tokens");
        expect(rows).toHaveLength(1);
        expect(yield* toJson(rows)).not.toContain(created.plaintext);
        expect(rows[0]?.["token_hash"]).toMatch(/^[0-9a-f]{64}$/u);

        const listed = yield* account("GET", "/account/mcp-tokens");
        expect(listed.body).toMatchObject({
          tokens: [
            {
              id: created.token.id,
              label: "Desk",
              scopes: ["read_runs", "read_plan"],
              lastUsedAt: null,
              revokedAt: null,
            },
          ],
        });
        expect(yield* toJson(listed.body)).not.toContain(created.plaintext);
      }),
    ),
  );

  it.effect("revokes a token so the MCP endpoint refuses it", () =>
    scoped(
      Effect.gen(function* () {
        const { account, rpc, createToken } = yield* setup;
        const created = yield* createToken({ label: "Desk" });
        expect(
          (yield* rpc(created.plaintext, { jsonrpc: "2.0", id: 1, method: "ping" })).status,
        ).toBe(200);

        const revoked = yield* account("DELETE", `/account/mcp-tokens/${created.token.id}`);
        expect(revoked.status).toBe(200);
        expect(revoked.body).toMatchObject({ token: { id: created.token.id } });

        const refused = yield* rpc(created.plaintext, { jsonrpc: "2.0", id: 2, method: "ping" });
        expect(refused.status).toBe(401);
        expect(refused.body).toMatchObject({ error: { code: -32001 } });
        expect((yield* account("DELETE", "/account/mcp-tokens/mcp_unknown")).status).toBe(404);
      }),
    ),
  );

  it.effect("creates one token for one identifier, and never repeats its text", () =>
    scoped(
      Effect.gen(function* () {
        const { accountsSql, account, createToken } = yield* setup;
        const request = { id: "token-of-client", label: "Desk" };
        const created = yield* createToken(request);
        expect(created.token.id).toBe("token-of-client");
        const repeat = yield* account("POST", "/account/mcp-tokens", request);
        expect(repeat.status).toBe(409);
        expect(yield* toJson(repeat.body)).not.toContain(created.plaintext);
        expect(yield* accountsSql.query("SELECT id FROM mcp_tokens")).toEqual([
          { id: "token-of-client" },
        ]);
        expect(
          yield* accountsSql.query(
            "SELECT detail FROM security_events WHERE kind = 'mcp_token_created'",
          ),
        ).toEqual([{ detail: "token-of-client" }]);
        yield* account("DELETE", "/account/mcp-tokens/token-of-client");
        expect((yield* account("POST", "/account/mcp-tokens", request)).status).toBe(409);
      }),
    ),
  );

  it.effect("revokes every token when the account deletion is scheduled", () =>
    scoped(
      Effect.gen(function* () {
        const { accountsSql, account, rpc, createToken } = yield* setup;
        const created = yield* createToken({ label: "Desk" });

        expect((yield* account("POST", "/account/deletion")).status).toBe(200);

        expect(
          (yield* rpc(created.plaintext, { jsonrpc: "2.0", id: 1, method: "ping" })).status,
        ).toBe(401);
        expect(yield* accountsSql.query("SELECT user_id FROM account_deletion_queue")).toEqual([
          { user_id: "user-1" },
        ]);
        expect((yield* account("POST", "/account/mcp-tokens", { label: "New" })).status).toBe(400);

        expect((yield* account("DELETE", "/account/deletion")).status).toBe(200);
        expect(yield* accountsSql.query("SELECT user_id FROM account_deletion_queue")).toEqual([]);
      }),
    ),
  );
});

describe("the MCP endpoint", () => {
  it.effect("refuses requests without a valid bearer token", () =>
    scoped(
      Effect.gen(function* () {
        const { send, rpc } = yield* setup;
        const missing = yield* send("POST", "/mcp", { "content-type": "application/json" }, "{}");
        expect(missing.status).toBe(401);
        expect(missing.headers.get("www-authenticate")).toContain("Bearer");
        expect(missing.body).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32001 } });

        const session = yield* rpc("full-token", { jsonrpc: "2.0", id: 1, method: "ping" });
        expect(session.status).toBe(401);
        const unknown = yield* rpc(`lvr_mcp_${Str.repeat(32)("0")}`, {
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        });
        expect(unknown.status).toBe(401);

        const get = yield* send("GET", "/mcp", {});
        expect(get.status).toBe(405);
        expect(get.headers.get("allow")).toBe("POST");
      }),
    ),
  );

  it.effect("speaks JSON-RPC 2.0: initialize, notifications, and errors", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const { plaintext } = yield* createToken({ label: "Desk" });

        const init = yield* rpc(plaintext, {
          jsonrpc: "2.0",
          id: "init",
          method: "initialize",
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        });
        expect(init.status).toBe(200);
        expect(init.body).toMatchObject({
          jsonrpc: "2.0",
          id: "init",
          result: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} } },
        });

        const note = yield* rpc(plaintext, { jsonrpc: "2.0", method: "notifications/initialized" });
        expect(note.status).toBe(202);
        expect(note.body).toBeNull();

        const notJson = yield* rpc(plaintext, "{not json");
        expect(notJson.status).toBe(400);
        expect(notJson.body).toMatchObject({ error: { code: -32700 } });

        const batch = yield* rpc(plaintext, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
        expect(batch.status).toBe(400);
        expect(batch.body).toMatchObject({ error: { code: -32600 } });

        const wrongVersion = yield* rpc(plaintext, { jsonrpc: "1.0", id: 1, method: "ping" });
        expect(wrongVersion.body).toMatchObject({ error: { code: -32600 } });

        const unknown = yield* rpc(plaintext, { jsonrpc: "2.0", id: 7, method: "resources/list" });
        expect(unknown.status).toBe(404);
        expect(unknown.body).toMatchObject({ id: 7, error: { code: -32601 } });

        const noTool = yield* rpc(plaintext, callTool("delete_everything"));
        expect(noTool.body).toMatchObject({ error: { code: -32602 } });
      }),
    ),
  );

  it.effect("lists only the tools that the token scopes allow", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const reader = yield* createToken({ label: "Reader" });
        const planner = yield* createToken({ label: "Planner", scopes: ["write_plan"] });

        const toolNames = (token: string) =>
          Effect.flatMap(rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }), (reply) =>
            Effect.map(Schema.decodeUnknownEffect(ToolNames)(reply.body), (decoded) =>
              Arr.map(decoded.result.tools, (tool) => tool.name),
            ),
          );

        expect(yield* toolNames(reader.plaintext)).toEqual([
          "list_runs",
          "get_run",
          "get_fitness",
          "get_plan",
          "get_prediction",
          "list_workouts",
          "list_catalogue",
          "list_scheduled_runs",
          "suggest_workout",
        ]);
        expect(yield* toolNames(planner.plaintext)).toEqual([
          "update_plan",
          "save_workout",
          "delete_workout",
          "schedule_run",
          "delete_scheduled_run",
        ]);
      }),
    ),
  );

  it.effect("gives each scope of the contract at least one tool and refuses other scopes", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, account, createToken } = yield* setup;
        for (const scope of McpScope.literals) {
          const created = yield* createToken({ label: `Only ${scope}`, scopes: [scope] });
          const reply = yield* rpc(created.plaintext, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
          });
          const tools = (yield* Schema.decodeUnknownEffect(ToolNames)(reply.body)).result.tools;
          expect([scope, tools.length > 0]).toEqual([scope, true]);
        }
        const watch = yield* account("POST", "/account/mcp-tokens", {
          label: "Watch",
          scopes: ["write_watch"],
        });
        expect(watch.status).toBe(400);
      }),
    ),
  );

  it.effect("runs the read tools and records each call in the audit trail", () =>
    scoped(
      Effect.gen(function* () {
        const { account, rpc, createToken } = yield* setup;
        const { plaintext } = yield* createToken({ label: "Desk" });

        const runs = yield* rpc(plaintext, callTool("list_runs", { limit: 5 }));
        expect(runs.status).toBe(200);
        expect(runs.body).toMatchObject({
          result: {
            isError: false,
            structuredContent: {
              runs: [
                {
                  id: "run-1",
                  distanceM: 6000,
                  load: 50,
                  loadBasis: "average-power",
                  weather: null,
                },
              ],
            },
          },
        });

        const run = yield* rpc(plaintext, callTool("get_run", { runId: "run-1" }));
        expect(run.body).toMatchObject({
          result: { isError: false, structuredContent: { run: { id: "run-1" }, stepResults: [] } },
        });

        const missing = yield* rpc(plaintext, callTool("get_run", { runId: "run-x" }));
        expect(missing.body).toMatchObject({
          result: { isError: true, content: [{ type: "text", text: "Run run-x not found." }] },
        });

        const badArgs = yield* rpc(plaintext, callTool("list_runs", { limit: 0 }));
        expect(badArgs.body).toMatchObject({ result: { isError: true } });

        const fitness = yield* rpc(plaintext, callTool("get_fitness"));
        expect(fitness.body).toMatchObject({ result: { isError: false } });
        const { result: fitnessResult } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ result: Schema.Struct({ structuredContent: Schema.Unknown }) }),
        )(fitness.body);
        expect(fitnessResult.structuredContent).toHaveProperty("latestCpWatts", null);
        expect(fitnessResult.structuredContent).not.toHaveProperty("latestWPrimeJoules");

        const plan = yield* rpc(plaintext, callTool("get_plan"));
        expect(plan.body).toMatchObject({ result: { structuredContent: { plan: null } } });

        const prediction = yield* rpc(plaintext, callTool("get_prediction"));
        expect(prediction.body).toMatchObject({
          result: { isError: false, structuredContent: { version: 1, refusal: "no-cp" } },
        });

        const listed = yield* account("GET", "/account/mcp-tokens");
        expect(listed.body).toMatchObject({
          tokens: [{ label: "Desk", lastUsedAt: expect.any(Number) }],
        });
        const { audit } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            audit: Schema.Array(
              Schema.Struct({
                tool: Schema.String,
                outcome: Schema.String,
                tokenLabel: Schema.String,
              }),
            ),
          }),
        )(listed.body);
        expect(
          Arr.sort(
            Arr.map(audit, (entry) => `${entry.tool}:${entry.outcome}`),
            Str.Order,
          ),
        ).toEqual([
          "get_fitness:ok",
          "get_plan:ok",
          "get_prediction:ok",
          "get_run:error",
          "get_run:ok",
          "list_runs:error",
          "list_runs:ok",
        ]);
        expect(Arr.every(audit, (entry) => entry.tokenLabel === "Desk")).toBe(true);
      }),
    ),
  );

  it.effect("refuses update_plan without write_plan and saves the plan with it", () =>
    scoped(
      Effect.gen(function* () {
        const { account, rpc, createToken } = yield* setup;
        const reader = yield* createToken({ label: "Reader" });
        const planner = yield* createToken({
          label: "Planner",
          scopes: ["read_plan", "write_plan"],
        });

        const denied = yield* rpc(reader.plaintext, callTool("update_plan", PLAN, 3));
        expect(denied.status).toBe(403);
        expect(denied.body).toMatchObject({ id: 3, error: { code: -32003 } });

        const saved = yield* rpc(planner.plaintext, callTool("update_plan", PLAN));
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({
          result: { isError: false, structuredContent: { plan: { blockWeeks: [] } } },
        });

        const badDate = yield* rpc(
          planner.plaintext,
          callTool("update_plan", {
            ...PLAN,
            adaptations: [
              {
                id: "a-1",
                kind: "illness",
                startDate: "2027-02-29",
                endDate: "2027-03-07",
                capacityPct: 0,
              },
            ],
          }),
        );
        expect(badDate.body).toMatchObject({ result: { isError: true } });

        const readBack = yield* rpc(planner.plaintext, callTool("get_plan"));
        expect(readBack.body).toMatchObject({
          result: { structuredContent: { plan: { goalRace: null, adaptations: [] } } },
        });

        const audit = yield* account("GET", "/account/mcp-tokens");
        expect(audit.body).toMatchObject({
          audit: expect.arrayContaining([
            expect.objectContaining({
              tool: "update_plan",
              outcome: "denied",
              tokenLabel: "Reader",
            }),
            expect.objectContaining({ tool: "update_plan", outcome: "ok", tokenLabel: "Planner" }),
          ]),
        });
      }),
    ),
  );

  it.effect("refuses each plan tool to a token without its scope", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const reader = yield* createToken({ label: "Reader", scopes: ["read_plan"] });
        const writer = yield* createToken({ label: "Writer", scopes: ["write_plan"] });
        const runner = yield* createToken({ label: "Runner", scopes: ["read_runs"] });
        const cases = [
          // The prediction holds values of the plan and of the runs.
          { token: reader.plaintext, tool: "get_prediction" },
          { token: runner.plaintext, tool: "get_prediction" },
          { token: writer.plaintext, tool: "list_workouts" },
          { token: writer.plaintext, tool: "list_catalogue" },
          { token: writer.plaintext, tool: "list_scheduled_runs" },
          { token: writer.plaintext, tool: "suggest_workout" },
          { token: reader.plaintext, tool: "suggest_workout" },
          { token: runner.plaintext, tool: "suggest_workout" },
          { token: reader.plaintext, tool: "generate_plan" },
          { token: writer.plaintext, tool: "generate_plan" },
          { token: reader.plaintext, tool: "save_workout" },
          { token: reader.plaintext, tool: "delete_workout" },
          { token: reader.plaintext, tool: "schedule_run" },
          { token: reader.plaintext, tool: "delete_scheduled_run" },
        ];
        for (const { token, tool } of cases) {
          const denied = yield* rpc(token, callTool(tool));
          expect(denied.status, tool).toBe(403);
          expect(denied.body).toMatchObject({ error: { code: -32003 } });
        }
      }),
    ),
  );

  it.effect("plans a run with the plan tools and explains a refused write", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const { plaintext } = yield* createToken({
          label: "Planner",
          scopes: ["read_plan", "write_plan"],
        });
        const call = (name: string, args: unknown) =>
          Effect.map(rpc(plaintext, callTool(name, args)), (reply) => {
            expect(reply.status, name).toBe(200);
            return reply.body;
          });
        const done = (data: unknown) => ({ result: { isError: false, structuredContent: data } });
        const refused = (text: string) => ({
          result: { isError: true, content: [{ text: expect.stringContaining(text) }] },
        });

        expect(yield* call("list_catalogue", {})).toMatchObject(
          done({
            templates: expect.arrayContaining([expect.objectContaining({ id: "reps-threshold" })]),
          }),
        );
        const workout = {
          workoutId: "w-1",
          ...workoutRequest(repeatWorkout("w-1", 5), null, true),
        };
        expect(yield* call("save_workout", workout)).toMatchObject(
          done({ workout: { revision: 1, workout: { name: "5 x 4 min threshold" } } }),
        );
        expect(yield* call("save_workout", { ...workout, workoutId: "w-2" })).toMatchObject(
          refused("w-2"),
        );
        expect(yield* call("list_workouts", {})).toMatchObject(done({ workouts: [{ id: "w-1" }] }));

        const run = { scheduledRunId: "s-1", ...runRequest("2026-12-22", null) };
        expect(yield* call("schedule_run", run)).toMatchObject(done({ run: { id: "s-1" } }));
        expect(yield* call("schedule_run", { ...run, date: "2026-12-23" })).toMatchObject(
          refused("s-1"),
        );
        expect(yield* call("schedule_run", { ...run, date: "soon" })).toMatchObject(
          refused("Invalid arguments"),
        );
        const week = { from: "2026-12-21", to: "2026-12-27" };
        expect(yield* call("list_scheduled_runs", week)).toMatchObject(
          done({ runs: [{ id: "s-1", date: "2026-12-22" }] }),
        );
        expect(yield* call("list_scheduled_runs", { from: week.to, to: week.from })).toMatchObject(
          refused("from"),
        );
        expect(
          yield* call("delete_scheduled_run", { scheduledRunId: "s-1", baseRevision: 7 }),
        ).toMatchObject(refused("s-1"));
        expect(
          yield* call("delete_scheduled_run", { scheduledRunId: "s-1", baseRevision: 1 }),
        ).toMatchObject(done({ deletedScheduledRunId: "s-1" }));
        expect(yield* call("delete_workout", { workoutId: "w-1", baseRevision: 1 })).toMatchObject(
          done({ deletedWorkoutId: "w-1" }),
        );
        expect(yield* call("delete_workout", { workoutId: "w-9", baseRevision: 1 })).toMatchObject(
          refused("w-9"),
        );
      }),
    ),
  );

  it.effect("generates a plan, and refuses a stale save of it", () =>
    scoped(
      Effect.gen(function* () {
        const { createToken, rpc, userSql } = yield* setup;
        yield* updateSettings(userSql, { cpMode: "manual", manualCpWatts: 250 });
        const { plaintext } = yield* createToken({
          label: "Planner",
          scopes: ["read_runs", "read_plan", "write_plan"],
        });
        const call = (name: string, args: unknown) =>
          Effect.map(rpc(plaintext, callTool(name, args)), (reply) => reply.body);
        const done = (data: unknown) => ({ result: { isError: false, structuredContent: data } });
        const refused = (text: string) => ({
          result: { isError: true, content: [{ text: expect.stringContaining(text) }] },
        });

        expect(yield* call("generate_plan", {})).toMatchObject(refused("no goal race"));
        const day = formatEpochDayToIsoDate(
          Math.floor((yield* TestClock.withLive(Clock.currentTimeMillis)) / 86_400_000) + 60,
        );
        const goalRace = {
          name: "Ten",
          date: day,
          distanceKm: 10,
          targetMinSec: 2700,
          targetMaxSec: 2820,
        };
        const plan = { ...PLAN, goalRace };
        yield* call("update_plan", plan);
        expect(yield* call("generate_plan", {})).toMatchObject(done({ applied: false }));
        expect((yield* listScheduledRuns(userSql, null)).items).toEqual([]);
        expect(yield* call("generate_plan", { apply: true })).toMatchObject(
          done({ applied: true, plan: { revision: 2 } }),
        );
        expect((yield* listScheduledRuns(userSql, null)).items).not.toEqual([]);
        expect(yield* call("update_plan", { ...plan, baseRevision: 1 })).toMatchObject(
          refused("Read it again"),
        );
        expect(yield* call("update_plan", { ...plan, baseRevision: 2 })).toMatchObject(
          done({ plan: { revision: 3 } }),
        );
        expect(yield* call("suggest_workout", {})).toMatchObject(
          done({ rulesVersion: "rules-v5" }),
        );
      }),
    ),
  );

  it.effect("describes the arguments of each plan tool with resolvable references", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const { plaintext } = yield* createToken({ label: "Planner", scopes: ["write_plan"] });
        const reply = yield* rpc(plaintext, { jsonrpc: "2.0", id: 1, method: "tools/list" });
        const { result } = yield* Schema.decodeUnknownEffect(ToolSchemas)(reply.body);
        const schedule = Arr.filter(result.tools, (tool) => tool.name === "schedule_run").at(0);
        expect(schedule?.inputSchema).toMatchObject({
          type: "object",
          required: ["scheduledRunId", "date", "source", "status"],
        });
        for (const { inputSchema } of result.tools) {
          const definitions = Rec.keys(inputSchema.$defs ?? {});
          const text = yield* toJson(inputSchema);
          const references = Arr.map(
            Arr.fromIterable(Str.matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/gu)(text)),
            (match) => match[1],
          );
          expect(Str.split(text, '"$ref"').length - 1).toBe(references.length);
          expect(definitions).toEqual(expect.arrayContaining(references));
        }
      }),
    ),
  );

  it.effect("rejects oversized POST /mcp bodies with 413 instead of 400", () =>
    scoped(
      Effect.gen(function* () {
        const { rpc, createToken } = yield* setup;
        const { plaintext } = yield* createToken({ label: "Limit", scopes: ["read_runs"] });
        const oversized = Str.repeat(maxBodyBytes("/mcp") + 1)("a");
        const reply = yield* rpc(plaintext, oversized);
        expect(reply.status).toBe(413);
      }),
    ),
  );
});
