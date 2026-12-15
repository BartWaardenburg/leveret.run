import type { RunDetailDocument, RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/** One answer of the fake API. A `pending` answer never arrives. */
interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly pending?: true;
}

/** A request that the fake API received. */
interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** A fake of the API Worker and the requests it received. */
export interface ApiFake {
  readonly layer: Layer.Layer<HttpClient.HttpClient>;
  readonly requests: Array<Received>;
}

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

/**
 * A fake of the API Worker. It answers each request by its path, as
 * `/runs`, and gives 404 for a path that it does not know. A list of
 * answers gives them in order, then repeats the last one.
 */
export const apiRoutes = (
  routes: Readonly<Record<string, Answer | ReadonlyArray<Answer>>>,
): ApiFake => {
  const requests: Array<Received> = [];
  const counts = new Map<string, number>();
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.suspend(() => {
        const url = new URL(request.url);
        requests.push({
          method: request.method,
          url: request.url,
          headers: { ...request.headers },
          body: bodyText(request),
        });
        const route = routes[url.pathname];
        const seen = counts.get(url.pathname) ?? 0;
        counts.set(url.pathname, seen + 1);
        const answers: ReadonlyArray<Answer> =
          route === undefined ? [] : "status" in route ? [route] : route;
        const answer = answers[Math.min(seen, answers.length - 1)] ?? {
          status: 404,
          body: { _tag: "@leveret/contract/NotFoundError", message: "Not found." },
        };
        return answer.pending === true
          ? Effect.never
          : Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json(answer.body, {
                  status: answer.status,
                  headers: answer.headers ?? {},
                }),
              ),
            );
      }),
    ).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://api.test"))),
  );
  return { layer, requests };
};

/** The `POST` requests that the fake API received, in order. */
export const posted = (fake: ApiFake): ReadonlyArray<Received> =>
  Arr.filter(fake.requests, (request) => request.method === "POST");

/** The URLs of requests. */
export const urlsOf = (requests: ReadonlyArray<Received>): ReadonlyArray<string> =>
  Arr.map(requests, (request) => request.url);

/** The JSON bodies of requests. */
export const bodiesOf = (
  requests: ReadonlyArray<Received>,
): Effect.Effect<ReadonlyArray<unknown>, Schema.SchemaError> =>
  Effect.forEach(requests, (request) =>
    Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(request.body),
  );

/** The 401 answer of a protected endpoint without a session. */
export const unauthorized: Answer = {
  status: 401,
  body: { _tag: "@leveret/contract/Unauthorized", message: "Missing or invalid session." },
};

/** An answer that never arrives: the request stays in flight. */
export const pending: Answer = { status: 0, body: null, pending: true };

/** The session of a signed-in user. */
export const session: Answer = {
  status: 200,
  body: { userId: "user-1", deviceId: "device-1", expiresAt: 1_900_000_000_000 },
};

const signature = {
  paceSecPerKm: Arr.makeBy(64, (index) => (index === 10 ? null : 300 + (index % 8) * 5)),
  heartRateBpm: Arr.makeBy(64, (index) => 140 + (index % 10)),
};

/** One run summary as the API sends it. */
export const sampleRun: RunSummary = {
  id: "run_0123456789abcdef",
  sourceId: "stryd:9001:1760513400",
  filename: "tempo.fit",
  startedAt: 1_792_049_400_000,
  durationSec: 3725,
  distanceM: 12_345,
  averagePowerW: 281.4,
  maxPowerW: 402,
  averageHeartRateBpm: 151.6,
  maxHeartRateBpm: 171,
  averageSpeedMps: 3.31,
  averageCadenceSpm: 178,
  elevationGainM: 42,
  strydCpWatts: 285,
  signature64: signature,
  bestPowers: [{ durationSec: 60, watts: 380 }],
  changeSeq: 1,
};

/** The run list with one run. */
export const runList: Answer = { status: 200, body: { version: 1, runs: [sampleRun] } };

/** The detail of the sample run: 120 seconds of 1 Hz samples with a gap and a stop. */
const runDetail: RunDetailDocument = {
  version: 1,
  run: sampleRun,
  columns: {
    elapsedSec: Arr.makeBy(120, (index) => index),
    powerW: Arr.makeBy(120, (index) => (index === 30 ? null : 250 + (index % 20))),
    heartRateBpm: Arr.makeBy(120, (index) => 130 + Math.floor(index / 4)),
    speedMps: Arr.makeBy(120, (index) => (index < 5 ? 0 : 3 + (index % 10) / 10)),
    cadenceSpm: Arr.makeBy(120, () => 178),
    altitudeM: Arr.makeBy(120, () => null),
    distanceM: Arr.makeBy(120, (index) => index * 3),
    lat: Arr.makeBy(120, () => null),
    lon: Arr.makeBy(120, () => null),
  },
};

/** The fitness report with two days and two critical power entries. */
const fitnessReport: Answer = {
  status: 200,
  body: {
    version: 1,
    latestCpWatts: 288,
    series: [
      { date: "2026-10-14", load: 0, fitness: 40.2, fatigue: 50.1, form: -9.9 },
      { date: "2026-10-15", load: 95.3, fitness: 41.5, fatigue: 58.7, form: -17.2 },
    ],
    cpHistory: [
      { date: "2026-10-01", leveretCpWatts: 281, strydCpWatts: null, runId: "run_a" },
      { date: "2026-10-15", leveretCpWatts: 288, strydCpWatts: 285, runId: sampleRun.id },
    ],
  },
};

/** The answers of the API for a signed-in user. */
export const signedInRoutes: Readonly<Record<string, Answer>> = {
  "/health": { status: 200, body: { status: "ok" } },
  "/auth/session": session,
  "/runs": runList,
  [`/runs/${sampleRun.id}`]: { status: 200, body: runDetail },
  "/fitness": fitnessReport,
};

/** The answers of the API for a browser without a session. */
export const signedOutRoutes: Readonly<Record<string, Answer>> = {
  "/health": { status: 200, body: { status: "ok" } },
  "/auth/session": unauthorized,
  "/runs": unauthorized,
  [`/runs/${sampleRun.id}`]: unauthorized,
  "/fitness": unauthorized,
};
