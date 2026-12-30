/** The text of an internal error stays in the log, and no answer of the API or the MCP server holds it. */
import { describe, expect, it } from "@effect/vitest";
import { LeveretApi } from "@leveret/contract/Api";
import { sha256Hex } from "@leveret/ingest/ColumnCodec";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import { pipe } from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { deflateSync } from "node:zlib";
import { fitFile, gpxFile } from "./support/activities.ts";
import {
  CAUSES,
  openOutageApi,
  type Outage,
  type OutageApi,
  recordingBody,
  RUN_START_MS,
  SESSION_TOKEN,
} from "./support/outage.ts";
import { makePasskey } from "./support/passkey.ts";

const NEUTRAL = "Something went wrong in Leveret. Try again later.";

/** The texts of a database, a bucket, a library or a stack. */
const INTERNAL_TEXT =
  /secret|D1_|SQLITE|SELECT |R2Error|StoreError|SchemaError|SyntaxError|InvalidCharacter|\bat \S+:\d+/u;

/** Data that no log line may hold: credentials, a challenge, and values of the test recordings. */
const PRIVATE_DATA = [
  SESSION_TOKEN,
  "challenge-credential",
  "52.3",
  "52.1",
  '"latitude"',
  "TFZSQw",
];

const WORKOUT =
  '{"workout":{"version":1,"id":"w-1","name":"Easy","family":"easy","elements":[{"type":"step","kind":"work","name":"Easy","end":{"type":"seconds","seconds":600},"target":{"type":"none"}}]},"autoName":false}';
const SCHEDULED_RUN =
  '{"date":"2100-01-02","source":{"type":"saved","workoutId":"w-1"},"status":"planned"}';
const CREDENTIAL =
  '{"challengeId":"challenge-credential","response":{"id":"AAEC","rawId":"AAEC","type":"public-key","response":{"clientDataJSON":"AA","authenticatorData":"AA","signature":"AA","attestationObject":"AA"},"clientExtensionResults":{}}}';

/** A body that decodes, for each endpoint with a payload. */
const BODIES: Readonly<Record<string, string>> = {
  "POST /auth/passkey/register/options": '{"deviceLabel":"Web"}',
  "POST /auth/passkey/register/verify": CREDENTIAL,
  "POST /auth/passkey/login/verify": CREDENTIAL,
  "POST /auth/passkey/check/verify": CREDENTIAL,
  "POST /auth/watch/code": '{"deviceLabel":"Watch"}',
  "POST /auth/watch/claim": '{"code":"ABCDEF"}',
  "POST /auth/watch/poll": '{"code":"ABCDEF","pollSecret":"challenge-credential"}',
  "POST /imports/fit": `{"filename":"run.fit","fitBase64":"${Base64.encode(fitFile(RUN_START_MS - 9_000_000))}"}`,
  "POST /imports/strava": `{"activities":[{"path":"activities/1.gpx","dataBase64":"${Base64.encode(gpxFile(RUN_START_MS - 18_000_000))}"}]}`,
  "PATCH /runs/:runId": '{"title":"Tempo"}',
  "POST /runs/:runId/trim": '{"startSec":10,"endSec":50}',
  "POST /workouts/today": "{}",
  "PUT /workouts/:workoutId": WORKOUT,
  "PUT /scheduled-runs/:scheduledRunId": SCHEDULED_RUN,
  "POST /scheduled-runs/batch": `{"operations":[{"type":"put","id":"s-1","run":${SCHEDULED_RUN}}]}`,
  "POST /shoes": '{"brand":"Nike","model":"Pegasus"}',
  "PATCH /shoes/:shoeId": '{"customName":"Daily"}',
  "POST /routes":
    '{"name":"Park Loop","distanceM":5000,"elevationGainM":20,"shape":"loop","polyline":"abc"}',
  "POST /routes/snap":
    '{"waypoints":[{"lat":52.37,"lon":4.89},{"lat":52.38,"lon":4.9}],"preference":"pedestrian","snapToPaths":true}',
  "POST /routes/elevation": '{"polyline":"_p~iF~ps|U_ulLnnqC"}',
  "PATCH /routes/:routeId": '{"name":"Loop"}',
  "POST /stretches":
    '{"name":"Hill","distanceM":100,"elevationGainM":0,"avgGradePct":0,"source":{"runId":"run-1","startSec":5,"endSec":40}}',
  "PATCH /stretches/:stretchId": '{"name":"Hill"}',
  "PATCH /settings": '{"timeZone":"Europe/Amsterdam"}',
  "PUT /plan": '{"goalRace":null,"blockWeeks":[],"adaptations":[]}',
  "POST /plan/generate": "{}",
  "POST /account/passkeys": CREDENTIAL,
  "PATCH /account/passkeys/:passkeyId": '{"label":"Desk"}',
  "POST /account/mcp-tokens": '{"label":"Desk"}',
};

const QUERIES: Readonly<Record<string, string>> = {
  "GET /account/export/files": "?archive=0",
  "GET /map/places": "?q=utrecht",
  "GET /scheduled-runs": "?from=2100-01-01&to=2100-01-07",
  "DELETE /scheduled-runs/:scheduledRunId": "?baseRevision=1",
  "DELETE /workouts/:workoutId": "?baseRevision=1",
  "POST /trash/runs/:runId/restore": "?baseChangeSeq=1",
};

/** The endpoints that read no store, or only the session, so no outage of the test can fail them. */
const WITHOUT_INTERNAL_ERROR = [
  "GET /auth/passkey/check",
  "GET /auth/session",
  "GET /health",
  "GET /routes/router",
  "POST /routes/elevation",
  "POST /routes/snap",
];

/** The outage that must fail an endpoint, or `null` when no outage can fail it. */
const outageOf = (key: string): Outage | null => {
  if (Arr.contains(WITHOUT_INTERNAL_ERROR, key)) {
    return null;
  }
  if (Str.includes(" /map/")(key)) {
    return "R2";
  }
  return / \/(?:auth|account\/(?:sessions|passkeys|mcp-tokens))\b/u.test(key) ? "D1" : "store";
};

const endpoints = Arr.empty<{
  readonly key: string;
  readonly method: string;
  readonly path: string;
}>();
HttpApi.reflect(LeveretApi, {
  onGroup: () => {},
  onEndpoint: ({ endpoint: { method, path } }) => {
    endpoints.push({ key: `${method} ${path}`, method, path });
  },
});

const pathOf = (key: string, path: string): string =>
  pipe(
    path,
    Str.replace(":runId", key === "PUT /runs/:runId/recording" ? "run-2" : "run-1"),
    Str.replace(/:[A-Za-z0-9_]+/gu, "id-1"),
  );

/** Arguments that decode, for each tool that needs some. */
const TOOL_ARGUMENTS: Readonly<Record<string, string>> = {
  get_run: '{"runId":"run-1"}',
  update_plan: '{"goalRace":null,"blockWeeks":[],"adaptations":[]}',
  save_workout: `{"workoutId":"w-1",${Str.slice(1)(WORKOUT)}`,
  delete_workout: '{"workoutId":"w-1","baseRevision":1}',
  list_scheduled_runs: '{"from":"2100-01-01","to":"2100-01-07"}',
  schedule_run: `{"scheduledRunId":"s-1",${Str.slice(1)(SCHEDULED_RUN)}`,
  delete_scheduled_run: '{"scheduledRunId":"s-1","baseRevision":1}',
};

const Challenge = Schema.fromJsonString(
  Schema.Struct({
    challengeId: Schema.String,
    options: Schema.Struct({ challenge: Schema.String }),
  }),
);
const PasskeyAnswer = Schema.fromJsonString(
  Schema.Struct({ challengeId: Schema.String, response: Schema.Unknown }),
);
const McpToken = Schema.fromJsonString(Schema.Struct({ plaintext: Schema.String }));
const ToolList = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
  }),
);
const ToolAnswer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
      isError: Schema.Boolean,
    }),
  }),
);

const RECORDING_HEADER =
  '{"version":1,"runId":"run-1","preparedRunId":null,"powerSource":"pod","device":"Watch","startedAt":1797408000000,"sampleRateHz":1,"columns":["elapsedSec"],"stepEvents":[]}';

/** The bytes of a sample block with a count of samples and no column. */
const sampleBlock = (sampleCount: number, version = 1): Uint8Array => {
  const bytes = new Uint8Array(11);
  bytes.set(new TextEncoder().encode("LVRC"));
  const view = new DataView(bytes.buffer);
  view.setUint8(4, version);
  view.setUint32(6, sampleCount, true);
  return bytes;
};

/** A recording with a right container around the given parts. */
const recordingOf = ({
  body = sampleBlock(0),
  header = RECORDING_HEADER,
  isDeflated = false,
  version = 1,
}: {
  readonly body?: Uint8Array;
  readonly header?: string;
  readonly isDeflated?: boolean;
  readonly version?: number;
}): Uint8Array => {
  const headerBytes = new TextEncoder().encode(header);
  const bytes = new Uint8Array(10 + headerBytes.length + body.length);
  bytes.set(new TextEncoder().encode("LVRR"));
  const view = new DataView(bytes.buffer);
  view.setUint8(4, version);
  view.setUint8(5, isDeflated ? 1 : 0);
  view.setUint32(6, headerBytes.length, true);
  bytes.set(headerBytes, 10);
  bytes.set(body, 10 + headerBytes.length);
  return bytes;
};

const deflatedZeros = (length: number): Uint8Array =>
  new Uint8Array(deflateSync(Buffer.alloc(length)));

const DAMAGED = "The recording is damaged or incomplete.";
const UNSUPPORTED = "The run is safe on your watch. Update the app to upload it.";
const TOO_LONG = "A run of more than 24 hours cannot upload. It stays on your watch.";

const InternalAnswer = Schema.fromJsonString(
  Schema.Struct({ _tag: Schema.String, message: Schema.String }),
);

/** The text of an answer. A download that fails halfway has none. */
const textOf = (response: Response): Effect.Effect<string> =>
  Effect.orElseSucceed(
    Effect.tryPromise(() => response.text()),
    () => "",
  );

/** Opens the API with the run `run-1`, uploaded as a watch recording. */
const openWithRun = Effect.gen(function* () {
  const api = yield* openOutageApi();
  const body = yield* recordingBody("run-1");
  const stored = yield* api.request("/runs/run-1/recording", { method: "PUT", body });
  expect(stored.status).toBe(200);
  expect(api.takeLogs()).toStrictEqual([]);
  return api;
});

/** Opens the MCP server with a token that has each scope. */
const openMcp = Effect.gen(function* () {
  const api = yield* openWithRun;
  const created = yield* api.request("/account/mcp-tokens", {
    method: "POST",
    body: '{"label":"Desk","scopes":["read_runs","read_plan","write_plan"]}',
  });
  const { plaintext } = yield* Schema.decodeEffect(McpToken)(yield* textOf(created));
  const send = (method: string, params: string) =>
    api.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${plaintext}` },
      body: `{"jsonrpc":"2.0","id":1,"method":"${method}","params":${params}}`,
    });
  return {
    api,
    send,
    rpc: (method: string) =>
      Effect.flatMap(Effect.flatMap(send(method, "{}"), textOf), Schema.decodeEffect(ToolList)),
    call: (name: string, args: string) =>
      send("tools/call", `{"name":"${name}","arguments":${args}}`).pipe(
        Effect.flatMap(textOf),
        Effect.flatMap(Schema.decodeEffect(ToolAnswer)),
        Effect.map(({ result }) => result),
      ),
  };
});

const expectUsefulLines = (lines: ReadonlyArray<string>): void => {
  for (const line of lines) {
    // The text for the client tells nothing about the cause.
    expect(line).not.toContain(NEUTRAL);
    for (const text of PRIVATE_DATA) {
      expect(line).not.toContain(text);
    }
  }
};

/** Sends one request to each endpoint during an outage. Gives the endpoints that answer 500, and the leaks. */
const walk = (outage: Outage) =>
  Effect.gen(function* () {
    let api: OutageApi = yield* openWithRun;
    const recording = yield* recordingBody("run-2");
    const failed: Array<string> = [];
    const leaks: Array<string> = [];
    for (const { key, method, path } of endpoints) {
      api.fail(outage);
      const body = key === "PUT /runs/:runId/recording" ? recording : BODIES[key];
      const answer = yield* api.request(`${pathOf(key, path)}${QUERIES[key] ?? ""}`, {
        method,
        ...(body === undefined ? {} : { body }),
      });
      const text = yield* textOf(answer);
      const logs = api.takeLogs();
      expect(text, `${key} needs a session`).not.toContain("Session is invalid");
      if (method !== "GET" && answer.status < 300) {
        // The next endpoint needs the session and the run that this one can end.
        api = yield* openWithRun;
      }
      if (INTERNAL_TEXT.test(text)) {
        leaks.push(`${outage}: ${key}`);
        continue;
      }
      expect(text, `${key} needs a request that decodes`).not.toContain("The request is not valid");
      expectUsefulLines(logs);
      if (answer.status >= 500) {
        failed.push(key);
        expect(yield* Schema.decodeEffect(InternalAnswer)(text), key).toStrictEqual({
          _tag: "@leveret/contract/InternalError",
          message: NEUTRAL,
        });
        const [line = ""] = Arr.filter(logs, Str.includes(CAUSES[outage]));
        expect(line, key).toContain('"operation"');
      }
    }
    return { failed, leaks };
  });

describe("an internal error", () => {
  it.effect.each(["D1", "store", "R2"] as const)(
    "gives the neutral text on each endpoint of the API during an outage of %s, and the log holds the cause",
    (outage) =>
      Effect.gen(function* () {
        const { failed, leaks } = yield* walk(outage);
        expect(leaks).toStrictEqual([]);
        for (const { key } of endpoints) {
          const expected = outageOf(key);
          if (expected === null || expected === outage) {
            expect(Arr.contains(failed, key), `${key} answers 500`).toBe(expected === outage);
          }
        }
      }).pipe(Effect.scoped),
  );

  it.effect("gives the neutral text on each tool of the MCP server", () =>
    Effect.gen(function* () {
      const { api, call, rpc } = yield* openMcp;
      const { tools } = (yield* rpc("tools/list")).result;
      expect(tools.length).toBeGreaterThan(5);
      api.fail("store");
      for (const { name } of tools) {
        const { content, isError } = yield* call(name, TOOL_ARGUMENTS[name] ?? "{}");
        expect(isError, name).toBe(true);
        expect(content[0]?.text, name).toBe(NEUTRAL);
        const logs = api.takeLogs();
        expect(Arr.some(logs, Str.includes(CAUSES.store)), name).toBe(true);
        expectUsefulLines(logs);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("stays out of the answer when the check of an MCP token fails", () =>
    Effect.gen(function* () {
      const { api, send } = yield* openMcp;
      api.fail("D1");
      const answer = yield* send("ping", "{}");
      expect(answer.status).toBe(500);
      expect(yield* textOf(answer)).not.toMatch(INTERNAL_TEXT);
      const logs = api.takeLogs();
      expect(Arr.some(logs, Str.includes(CAUSES.D1))).toBe(true);
      expect(Arr.join(logs, "")).not.toContain("lvr_mcp_");
    }).pipe(Effect.scoped),
  );
});

describe("the log of a failure that stops no request, or that comes after the start of an answer", () => {
  const FOLDER = /user-1\/runs\/run-2\/[^/"]+\/original\.lvrr/u;

  /** The one log line with `message`. */
  const lineWith = (logs: ReadonlyArray<string>, message: string): string => {
    const lines = Arr.filter(logs, Str.includes(message));
    expect(lines, message).toHaveLength(1);
    return lines[0] ?? "";
  };

  it.effect("names the run and the files that an upload leaves", () =>
    Effect.gen(function* () {
      const api = yield* openOutageApi();
      const body = yield* recordingBody("run-2");
      const put = api.request("/runs/run-2/recording", { method: "PUT", body });
      api.fail("R2");
      expect((yield* put).status).toBe(500);
      expect(lineWith(api.takeLogs(), "The files of an upload stay for now")).toMatch(FOLDER);

      yield* TestClock.adjust("2 hours");
      expect((yield* put).status).toBe(500);
      expect(lineWith(api.takeLogs(), "Unused run files stay for now")).toMatch(FOLDER);
    }).pipe(Effect.scoped),
  );

  it.effect("names the archive and the file at which a download stops", () =>
    Effect.gen(function* () {
      const api = yield* openWithRun;
      api.fail("R2");
      yield* textOf(yield* api.request("/account/export/files?archive=0"));
      const logs = api.takeLogs();
      expect(lineWith(logs, "An export archive stopped")).toContain(
        "leveret-recordings-1-of-1.zip",
      );
      expect(lineWith(logs, "A file of an export archive cannot be read")).toMatch(
        /user-1\/runs\/run-1\/[^/"]+\/original\.lvrr/u,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("names the path of an activity that is not stored", () =>
    Effect.gen(function* () {
      const api = yield* openOutageApi();
      api.fail("R2");
      const body = BODIES["POST /imports/strava"] ?? "";
      expect((yield* api.request("/imports/strava", { method: "POST", body })).status).toBe(200);
      expect(lineWith(api.takeLogs(), "Strava activity import failed")).toContain(
        "activities/1.gpx",
      );
    }).pipe(Effect.scoped),
  );
});

describe("a request that a library refuses", () => {
  it.effect.each<readonly [string, string, string, string, string]>([
    [
      "a FIT file that is not base64",
      "POST",
      "/imports/fit",
      '{"filename":"run.fit","fitBase64":"@@"}',
      "The file data is not base64.",
    ],
    [
      "a recording that is not base64",
      "PUT",
      "/runs/run-1/recording",
      `{"sha256":"${Str.repeat(64)("0")}","recordingBase64":"@@"}`,
      "The recording data is not base64.",
    ],
  ])("gets our own text for %s", ([, method, path, body, message]) =>
    Effect.gen(function* () {
      const api = yield* openOutageApi();
      const answer = yield* api.request(path, { method, body });
      expect(answer.status).toBe(400);
      expect((yield* Schema.decodeEffect(InternalAnswer)(yield* textOf(answer))).message).toBe(
        message,
      );
    }).pipe(Effect.scoped),
  );

  it.effect.each<readonly [string, Uint8Array, string, string]>([
    [
      "a header that is not JSON",
      recordingOf({ header: "heart-rate-171" }),
      DAMAGED,
      "decodeRecording.header",
    ],
    [
      "samples that end too early",
      recordingOf({ body: sampleBlock(1).subarray(0, 8) }),
      DAMAGED,
      "decodeRecording.samples",
    ],
    [
      "a container of a later version",
      recordingOf({ version: 2 }),
      UNSUPPORTED,
      "Unsupported recording version 2.",
    ],
    [
      "a header of a later version",
      recordingOf({ header: Str.replace('"version":1', '"version":2')(RECORDING_HEADER) }),
      UNSUPPORTED,
      "decodeRecording.header",
    ],
    [
      "a header without the prepared run",
      recordingOf({ header: Str.replace('"preparedRunId":null,', "")(RECORDING_HEADER) }),
      UNSUPPORTED,
      "preparedRunId",
    ],
    [
      "samples of a later version",
      recordingOf({ body: sampleBlock(0, 2) }),
      UNSUPPORTED,
      "Unsupported column object version 2.",
    ],
    [
      "more than 24 hours of samples",
      recordingOf({ body: sampleBlock(86_401) }),
      TOO_LONG,
      "Sample count 86401",
    ],
    [
      "more bytes than the limit after decompression",
      recordingOf({ body: deflatedZeros(17 * 1024 * 1024), isDeflated: true }),
      TOO_LONG,
      "16777216 byte limit",
    ],
  ])("gets our own text for a recording with %s", ([, bytes, message, reason]) =>
    Effect.gen(function* () {
      const api = yield* openOutageApi();
      const body = `{"sha256":"${yield* sha256Hex(bytes)}","recordingBase64":"${Base64.encode(bytes)}"}`;
      const answer = yield* api.request("/runs/run-1/recording", { method: "PUT", body });
      expect(answer.status).toBe(400);
      expect((yield* Schema.decodeEffect(InternalAnswer)(yield* textOf(answer))).message).toBe(
        message,
      );
      const logs = Arr.join(api.takeLogs(), "");
      expect(logs).toContain(reason);
      expect(logs).toContain('"runId":"run-1"');
      expect(logs).not.toContain("heart-rate");
    }).pipe(Effect.scoped),
  );

  it.effect("gets the text of a too long run for a body above the limit of the contract", () =>
    Effect.gen(function* () {
      const api = yield* openOutageApi();
      const body = `{"sha256":"${Str.repeat(64)("0")}","recordingBase64":"${Str.repeat(16 * 1024 * 1024 + 4)("A")}"}`;
      const answer = yield* api.request("/runs/run-1/recording", { method: "PUT", body });
      expect(answer.status).toBe(400);
      expect((yield* Schema.decodeEffect(InternalAnswer)(yield* textOf(answer))).message).toBe(
        TOO_LONG,
      );
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["register", 401, "Passkey registration verification failed."],
    ["login", 401, "Passkey authentication failed."],
    ["check", 400, "The passkey was not accepted."],
  ] as const)(
    "gets our own text for a passkey answer of %s to another challenge",
    ([ceremony, status, message]) =>
      Effect.gen(function* () {
        const api = yield* openOutageApi();
        const passkey = yield* makePasskey;
        if (ceremony !== "register") {
          yield* api.addPasskey(passkey);
        }
        const start = yield* api.request(`/auth/passkey/${ceremony}/options`, {
          method: "POST",
          body: "{}",
        });
        const { challengeId, options } = yield* Schema.decodeEffect(Challenge)(
          yield* textOf(start),
        );
        const sign = ceremony === "register" ? passkey.register : passkey.answer;
        const response = yield* sign("b3RoZXItY2hhbGxlbmdl");
        const answer = yield* api.request(`/auth/passkey/${ceremony}/verify`, {
          method: "POST",
          body: yield* Schema.encodeEffect(PasskeyAnswer)({ challengeId, response }),
        });
        expect(answer.status).toBe(status);
        const text = yield* textOf(answer);
        expect((yield* Schema.decodeEffect(InternalAnswer)(text)).message).toBe(message);
        const logs = Arr.join(api.takeLogs(), "");
        for (const secret of [challengeId, options.challenge, "b3RoZXItY2hhbGxlbmdl"]) {
          expect(text).not.toContain(secret);
          expect(logs).not.toContain(secret);
        }
      }).pipe(Effect.scoped),
  );

  it.effect.each(["register", "login", "check"])(
    "gets our own text for a passkey answer of %s that does not decode",
    (ceremony) =>
      Effect.gen(function* () {
        const api = yield* openOutageApi();
        const start = yield* api.request(`/auth/passkey/${ceremony}/options`, {
          method: "POST",
          body: "{}",
        });
        const { challengeId } = yield* Schema.decodeEffect(Challenge)(yield* textOf(start));
        const answer = yield* api.request(`/auth/passkey/${ceremony}/verify`, {
          method: "POST",
          body: `{"challengeId":"${challengeId}","response":{"id":"credential-9a","type":7}}`,
        });
        expect(answer.status).toBe(400);
        expect((yield* Schema.decodeEffect(InternalAnswer)(yield* textOf(answer))).message).toBe(
          "The passkey answer is not valid. Try again.",
        );
        const logs = Arr.join(api.takeLogs(), "");
        expect(logs).toContain("rawId");
        expect(logs).not.toContain("credential-9a");
        expect(logs).not.toContain(challengeId);
      }).pipe(Effect.scoped),
  );

  it.effect("gets the reason of wrong tool arguments without the name of the library error", () =>
    Effect.gen(function* () {
      const { call } = yield* openMcp;
      const { content, isError } = yield* call("list_runs", '{"limit":0}');
      expect(isError).toBe(true);
      expect(content[0]?.text).toMatch(/^Invalid arguments: Expected .*\["limit"\]$/su);
    }).pipe(Effect.scoped),
  );
});
