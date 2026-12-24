import type { AccountDeletionStatus, AccountSession } from "@leveret/contract/Account";
import type { AccountPasskey } from "@leveret/contract/Auth";
import type { ExportArchivesDocument } from "@leveret/contract/AccountExport";
import type { TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { RecordsDocument } from "@leveret/contract/Records";
import type { SavedRoute } from "@leveret/contract/Routes";
import type { RunDetailDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { Shoe } from "@leveret/contract/Shoes";
import type { PersonalStretch } from "@leveret/contract/Stretches";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** One answer of the fake API. A `pending` answer never arrives, and a `delay` in milliseconds holds one back. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly pending?: true;
  readonly delay?: number;
}

/** A request that the fake API received. */
export interface Received {
  readonly method: string;
  readonly url: string;
  readonly query: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** An answer that follows from the request, for a fake that keeps what it received. */
type Respond = (request: Received) => Answer;

/** What the fake API answers on one path. */
type Route = Answer | ReadonlyArray<Answer> | Respond;

/** The comparison of a run without an equal and without a comparable run. */
const noComparison = (runId: string): Answer => ({
  status: 200,
  body: { version: 1, runId, sessions: [], usual: [] },
});

/** The answer of a path that the test gives no route for. */
const defaultRoute = (pathname: string): Route | undefined => {
  const runId = /^\/runs\/([^/]+)\/comparison$/u.exec(pathname)?.[1];
  return runId === undefined ? undefined : noComparison(runId);
};

/** The next answer of a route. */
const answerOf = (route: Route | undefined, request: Received, seen: number): Answer => {
  if (typeof route === "function") {
    return route(request);
  }
  const answers: ReadonlyArray<Answer> =
    route === undefined ? [] : "status" in route ? [route] : route;
  return (
    answers[Math.min(seen, answers.length - 1)] ?? {
      status: 404,
      body: { _tag: "@leveret/contract/NotFoundError", message: "Not found." },
    }
  );
};

/** A fake of the API Worker and the requests it received. */
export interface ApiFake {
  readonly layer: Layer.Layer<HttpClient.HttpClient>;
  readonly requests: Array<Received>;
}

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

/** The map manifest of an API without a tile archive: each map shows its fallback SVG. */
const noMapTiles: Answer = {
  status: 200,
  body: {
    version: 1,
    available: false,
    labels: false,
    tileUrlTemplate: null,
    minZoom: 0,
    maxZoom: 15,
    bounds: null,
    tilesetId: "",
  },
};

/** The map manifest of an API that serves tiles, so a page mounts the live map. */
export const tilesAnswer: Answer = {
  status: 200,
  body: {
    version: 1,
    available: true,
    labels: false,
    tileUrlTemplate: null,
    minZoom: 0,
    maxZoom: 15,
    bounds: { west: 3.2, south: 50.7, east: 7.3, north: 53.6 },
    tilesetId: '"archive-1"',
  },
};

/** The answers of an API without saved workouts and without scheduled runs. */
export const emptyWeek: Readonly<Record<string, Answer>> = {
  "/workouts": { status: 200, body: { version: 1, workouts: [] } },
  "/scheduled-runs": {
    status: 200,
    body: { version: 1, today: "2026-12-22", timeZone: "UTC", cpWatts: 288, runs: [] },
  },
  "/workouts/today": {
    status: 200,
    body: { version: 1, date: "2026-12-22", rulesVersion: "rules-v1", candidates: [] },
  },
};

/**
 * A fake of the API Worker. It answers each request by its method and path,
 * as `PATCH /runs/x` or `PATCH /runs/*`, or else by its path, as `/runs`. It gives 404 for a
 * request that it does not know. A list of answers gives them in order,
 * then repeats the last one. A function answers from the request. `/map/manifest` answers `noMapTiles`, and the
 * week of a runner is empty, and a run has no comparable run, unless `routes` holds another answer.
 */
export const apiRoutes = (given: Readonly<Record<string, Route>>): ApiFake => {
  const routes: Readonly<Record<string, Route>> = {
    "/map/manifest": noMapTiles,
    ...emptyWeek,
    ...given,
  };
  const requests: Array<Received> = [];
  const counts = new Map<string, number>();
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.suspend(() => {
        const url = new URL(request.url);
        const received: Received = {
          method: request.method,
          url: request.url,
          query: UrlParams.toString(request.urlParams),
          headers: { ...request.headers },
          body: bodyText(request),
        };
        requests.push(received);
        const methodKey = `${request.method} ${url.pathname}`;
        const anyChild = Str.replace(/[^/]+$/u, "*")(methodKey);
        const key = Option.getOrElse(
          Arr.findFirst([methodKey, anyChild], (name) => routes[name] !== undefined),
          () => url.pathname,
        );
        const seen = counts.get(key) ?? 0;
        counts.set(key, seen + 1);
        const answer = answerOf(routes[key] ?? defaultRoute(url.pathname), received, seen);
        return answer.pending === true
          ? Effect.never
          : Effect.delay(
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json(answer.body, {
                    status: answer.status,
                    headers: answer.headers ?? {},
                  }),
                ),
              ),
              answer.delay ?? 0,
            );
      }),
    ).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://api.test"))),
  );
  return { layer, requests };
};

/** The requests with one method that the fake API received, in order. */
export const sent = (fake: ApiFake, method: string): ReadonlyArray<Received> =>
  Arr.filter(fake.requests, (request) => request.method === method);

/** The `POST` requests that the fake API received, in order. */
export const posted = (fake: ApiFake): ReadonlyArray<Received> => sent(fake, "POST");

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
export const runDetail: RunDetailDocument = {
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

/** The sessions of the user: this browser, a phone, and a watch. */
export const sampleSessions: ReadonlyArray<AccountSession> = [
  {
    id: "session_phone",
    label: "iPhone",
    scope: "full",
    createdAt: 1_790_000_000_000,
    lastSeenAt: 1_792_000_000_000,
    current: false,
  },
  {
    id: "session_web",
    label: "Web browser",
    scope: "full",
    createdAt: 1_791_000_000_000,
    lastSeenAt: 1_792_049_400_000,
    current: true,
  },
  {
    id: "session_watch",
    label: "Apple Watch",
    scope: "watch",
    createdAt: 1_789_000_000_000,
    lastSeenAt: 1_792_000_000_000,
    current: false,
  },
];

/** The passkeys of the user: one in use, and one that nobody used yet. */
export const samplePasskeys: readonly [AccountPasskey, AccountPasskey] = [
  {
    id: "passkey_laptop",
    label: "MacBook Pro",
    createdAt: Date.UTC(2026, 10, 2, 9),
    lastUsedAt: Date.UTC(2026, 11, 20, 9),
  },
  {
    id: "passkey_key",
    label: "Security key",
    createdAt: Date.UTC(2026, 11, 1, 9),
    lastUsedAt: null,
  },
];

/** The three archives of the recordings of an account. */
export const sampleArchives: ExportArchivesDocument = {
  version: 1,
  archives: Arr.map([84_200_000, 1_042_000_000, 312_400], (bytes, index) => ({
    index,
    runCount: 4,
    bytes,
    href: `/account/export/files?archive=${index}`,
  })),
};

/** The deletion state of an account without a scheduled deletion. */
export const sampleDeletion: AccountDeletionStatus = {
  version: 1,
  scheduledFor: null,
  counts: {
    runs: 12,
    routes: 1,
    stretches: 1,
    shoes: 2,
    workouts: 3,
    scheduledRuns: 1,
    sessions: 3,
  },
};

/** The Mondays of the 12 weeks of the saved plan. */
const PLAN_WEEK_STARTS: ReadonlyArray<string> = [
  "2026-12-14",
  "2026-12-21",
  "2026-12-28",
  "2027-01-04",
  "2027-01-11",
  "2027-01-18",
  "2027-01-25",
  "2027-02-01",
  "2027-02-08",
  "2027-02-15",
  "2027-02-22",
  "2027-03-01",
];

/**
 * A saved plan: a half marathon goal of 1:40:00 on 2027-03-07, 12 block
 * weeks from Monday 2026-12-14, and a vacation that starts in week 3.
 */
export const samplePlan: TrainingPlan = {
  goalRace: {
    name: "Half marathon",
    date: "2027-03-07",
    distanceKm: 21.0975,
    targetMinSec: 6000,
    targetMaxSec: 6000,
  },
  blockWeeks: Arr.map(PLAN_WEEK_STARTS, (startDate, index) => ({
    weekNumber: index + 1,
    startDate,
    phase: index < 4 ? ("base" as const) : index < 8 ? ("build" as const) : ("peak" as const),
    loadBudget: 300 + index * 10,
    longRunKm: 0,
    isDeload: index === 3 || index === 7,
    isBRace: false,
  })),
  adaptations: [
    {
      id: "adaptation_1_vacation_w3",
      kind: "vacation",
      startDate: "2026-12-28",
      endDate: "2027-01-10",
      capacityPct: 30,
    },
  ],
  updatedAt: 1_797_000_000_000,
  changeSeq: 4,
  revision: 4,
};

/** One prediction: `seconds` with a range of 3 percent on each side. */
const predicted = (
  distanceM: number,
  seconds: number,
  powerWatts: number,
): PredictionDocument["standard"][number] => ({
  distanceM,
  seconds,
  lowSeconds: seconds * 0.97,
  highSeconds: seconds * 1.03,
  powerWatts,
  rangeSource: "own-races",
  riegelSeconds: seconds + 60,
  danielsSeconds: seconds + 90,
});

/** The prediction of a runner with the goal of `samplePlan`: 1:41:40, and 3 races of which 2 held. */
export const samplePrediction: PredictionDocument = {
  version: 1,
  modelVersion: "prediction-v1",
  computedAt: 1_797_000_000_000,
  cpWatts: 288,
  cpSource: "fitted",
  ...(samplePlan.goalRace === null ? {} : { goalRace: samplePlan.goalRace }),
  goal: predicted(21_097.5, 6100, 270),
  target: { targetSeconds: 6000, requiredCpWatts: 293, gapWatts: 5, insideRange: true },
  standard: [
    predicted(5000, 1320, 297),
    predicted(10_000, 2760, 288),
    predicted(21_097.5, 6100, 270),
    predicted(42_195, 12_900, 256),
  ],
  history: [],
  backtest: {
    raceCount: 3,
    heldCount: 2,
    medianAbsErrorPct: 2.1,
    riegelMedianAbsErrorPct: 3.4,
    danielsMedianAbsErrorPct: 3.9,
    rows: [
      {
        date: "2026-06-14",
        runId: "run_race_1",
        distanceM: 10_000,
        actualSeconds: 2820,
        predictedSeconds: 2760,
        lowSeconds: 2650,
        highSeconds: 2870,
        errorPct: 2.17,
        held: true,
      },
      {
        date: "2026-09-20",
        runId: "run_race_2",
        distanceM: 21_097.5,
        actualSeconds: 6420,
        predictedSeconds: 6120,
        lowSeconds: 5900,
        highSeconds: 6340,
        errorPct: 4.9,
        held: false,
      },
      {
        date: "2026-10-18",
        runId: "run_race_3",
        distanceM: 5000,
        actualSeconds: 1310,
        predictedSeconds: 1320,
        lowSeconds: 1280,
        highSeconds: 1360,
        errorPct: -0.76,
        held: true,
      },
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
  "/plan": { status: 200, body: { version: 1, plan: null } },
  "/prediction": { status: 200, body: samplePrediction },
  "/account/sessions": { status: 200, body: { version: 1, sessions: sampleSessions } },
  "/account/passkeys": { status: 200, body: { version: 1, passkeys: samplePasskeys } },
  "/account/deletion": { status: 200, body: sampleDeletion },
  "/account/export/archives": { status: 200, body: sampleArchives },
};

/** The answers of the API for a browser without a session. */
export const signedOutRoutes: Readonly<Record<string, Answer>> = {
  "/health": { status: 200, body: { status: "ok" } },
  "/auth/session": unauthorized,
  "/runs": unauthorized,
  [`/runs/${sampleRun.id}`]: unauthorized,
  "/fitness": unauthorized,
};

/** One run summary of the `reps` family, `days` days before the workout run. */
const repsRun = (id: string, days: number, family: RunSummary["family"]): RunSummary => ({
  ...sampleRun,
  id,
  sourceId: `watch:${id}`,
  filename: `${id}.lvrr`,
  startedAt: 1_792_049_400_000 - days * 86_400_000,
  averagePowerW: 270 + days,
  ...(family === undefined ? {} : { family }),
});

/** A watch run of the `reps` family with three workout steps. */
export const workoutRun: RunSummary = repsRun("run_reps_now", 0, "reps");

/**
 * The runs of the user for the workout review: six earlier `reps` runs, one
 * later `reps` run, one earlier `easy` run, and one earlier run without a family.
 */
const workoutRunList: Answer = {
  status: 200,
  body: {
    version: 1,
    runs: [
      repsRun("run_reps_later", -1, "reps"),
      workoutRun,
      repsRun("run_easy_1", 1, "easy"),
      repsRun("run_reps_1", 2, "reps"),
      repsRun("run_none_1", 3, undefined),
      repsRun("run_reps_2", 4, "reps"),
      repsRun("run_reps_3", 6, "reps"),
      repsRun("run_reps_4", 8, "reps"),
      repsRun("run_reps_5", 10, "reps"),
      repsRun("run_reps_6", 12, "reps"),
    ],
  },
};

/** The detail of the workout run: 600 seconds in a warm-up, one rep and a cool-down. */
export const workoutDetail: RunDetailDocument = {
  ...runDetail,
  run: workoutRun,
  columns: {
    elapsedSec: Arr.makeBy(600, (index) => index),
    powerW: Arr.makeBy(600, (index) => (index >= 200 && index < 400 ? 300 : 220)),
    heartRateBpm: Arr.makeBy(600, (index) => 130 + Math.floor(index / 20)),
    speedMps: Arr.makeBy(600, () => 3.4),
    cadenceSpm: Arr.makeBy(600, () => 178),
    altitudeM: Arr.makeBy(600, () => null),
    distanceM: Arr.makeBy(600, (index) => index * 3.4),
    lat: Arr.makeBy(600, () => null),
    lon: Arr.makeBy(600, () => null),
  },
  stepResults: [
    {
      stepIndex: 0,
      name: "Warm-up",
      kind: "warmUp",
      startedAtSec: 0,
      endedAtSec: 200,
      actualDurationSec: 200,
      actualDistanceM: 680,
      averagePowerW: 220,
      averageHeartRateBpm: 134,
      averageSpeedMps: 3.4,
      plannedDurationSec: 200,
      plannedDistanceM: null,
      plannedMinPowerW: null,
      plannedMaxPowerW: null,
      inTargetPct: null,
    },
    {
      stepIndex: 1,
      name: "Rep 1",
      kind: "work",
      startedAtSec: 200,
      endedAtSec: 400,
      actualDurationSec: 200,
      actualDistanceM: 680,
      averagePowerW: 300,
      averageHeartRateBpm: 145,
      averageSpeedMps: 3.4,
      plannedDurationSec: null,
      plannedDistanceM: 1000,
      plannedMinPowerW: 290,
      plannedMaxPowerW: 310,
      inTargetPct: 100,
    },
    {
      stepIndex: 2,
      name: "Cool-down",
      kind: "coolDown",
      startedAtSec: 400,
      endedAtSec: 600,
      actualDurationSec: 200,
      actualDistanceM: 676.6,
      averagePowerW: 220,
      averageHeartRateBpm: 154,
      averageSpeedMps: 3.4,
      plannedDurationSec: null,
      plannedDistanceM: null,
      plannedMinPowerW: null,
      plannedMaxPowerW: null,
      inTargetPct: null,
    },
  ],
};

/** The answers of the API for a signed-in user with the workout run. */
export const workoutRoutes: Readonly<Record<string, Answer>> = {
  ...signedInRoutes,
  "/runs": workoutRunList,
  [`/runs/${workoutRun.id}`]: { status: 200, body: workoutDetail },
};

/** A short workout run: four samples at 0 to 3 s and two steps of 2 s. */
export const shortWorkoutRun: RunSummary = repsRun("run_reps_short", 0, "reps");

const shortStep = (stepIndex: number, name: string, startedAtSec: number) => ({
  stepIndex,
  name,
  kind: stepIndex === 0 ? ("warmUp" as const) : ("work" as const),
  startedAtSec,
  endedAtSec: startedAtSec + 2,
  actualDurationSec: 2,
  actualDistanceM: 8,
  averagePowerW: 250,
  averageHeartRateBpm: 140,
  averageSpeedMps: 4,
  plannedDurationSec: 2,
  plannedDistanceM: null,
  plannedMinPowerW: null,
  plannedMaxPowerW: null,
  inTargetPct: null,
});

/** The answers of the API for the short workout run. */
export const shortWorkoutRoutes: Readonly<Record<string, Answer>> = {
  ...signedInRoutes,
  "/runs": { status: 200, body: { version: 1, runs: [shortWorkoutRun] } },
  [`/runs/${shortWorkoutRun.id}`]: {
    status: 200,
    body: {
      ...runDetail,
      run: shortWorkoutRun,
      columns: {
        elapsedSec: [0, 1, 2, 3],
        powerW: [240, 245, 255, 260],
        heartRateBpm: [138, 139, 141, 142],
        speedMps: [4, 4, 4, 4],
        cadenceSpm: [178, 178, 178, 178],
        altitudeM: [null, null, null, null],
        distanceM: [0, 4, 8, 12],
        lat: [null, null, null, null],
        lon: [null, null, null, null],
      },
      stepResults: [shortStep(0, "Warm-up", 0), shortStep(1, "Rep 1", 2)],
    },
  },
};

/** The answer of a claimed watch pairing code. */
export const watchClaimed: Answer = {
  status: 200,
  body: {
    ok: true,
    deviceId: "device-w1",
    deviceLabel: "Apple Watch",
    expiresAt: 1_900_000_000_000,
  },
};

/** The 400 answer of a watch pairing code that is not valid or expired. */
export const watchCodeInvalid: Answer = {
  status: 400,
  body: { _tag: "@leveret/contract/BadRequestError", message: "Invalid or expired watch code." },
};

/** The 429 answer of too many watch pairing attempts. */
export const watchCodeRateLimited: Answer = {
  status: 429,
  body: { _tag: "@leveret/contract/TooManyRequestsError", message: "Too many attempts." },
};

/** A shoe in use with 512 km of its 700 km limit. */
export const sampleShoe: Shoe = {
  id: "shoe_endorphin",
  brand: "Saucony",
  model: "Endorphin Speed 4",
  customName: "Tempo pair",
  startingKm: 12,
  limitKm: 700,
  loggedKm: 500,
  defaultFamilies: ["steady_hard"],
  retiredAt: null,
  changeSeq: 3,
};

/** A retired shoe over its limit. */
const retiredShoe: Shoe = {
  ...sampleShoe,
  id: "shoe_ghost",
  brand: "Brooks",
  model: "Ghost 15",
  customName: null,
  startingKm: 0,
  loggedKm: 812,
  retiredAt: 1_790_000_000_000,
  changeSeq: 4,
};

/** A saved loop of 10.2 km with a surface and a waytype breakdown. */
export const sampleRoute: SavedRoute = {
  id: "route_river",
  name: "River loop",
  distanceM: 10_200,
  elevationGainM: 64,
  shape: "loop",
  surfaceBreakdown: [
    { label: "Asphalt", pct: 62 },
    { label: "Gravel", pct: 30 },
  ],
  waytypeBreakdown: [
    { label: "Path", pct: 55 },
    { label: "Road", pct: 45 },
  ],
  polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
  controlPoints: [],
  watchPolyline: "",
  elevation: null,
  changeSeq: 2,
};

/** A stretch with two attempts: a best of 4:10 and a later attempt of 4:22. */
export const sampleStretch: PersonalStretch = {
  id: "stretch_hill",
  name: "Water tower climb",
  routeId: null,
  distanceM: 1200,
  elevationGainM: 48,
  avgGradePct: 4,
  attempts: [
    {
      id: "attempt_1",
      stretchId: "stretch_hill",
      runId: "run_a",
      date: "2026-10-01",
      elapsedSeconds: 250,
      averagePowerW: 320,
      averageHeartRateBpm: 160,
      efficiencyWPerBpm: 2,
    },
    {
      id: "attempt_2",
      stretchId: "stretch_hill",
      runId: sampleRun.id,
      date: "2026-10-15",
      elapsedSeconds: 262,
      averagePowerW: 305,
      averageHeartRateBpm: 165,
      efficiencyWPerBpm: 1.85,
    },
  ],
  changeSeq: 5,
};

/** The settings of the user: km, watts, Celsius, 10 s smoothing and the automatic CP. */
export const sampleSettings: UserSettings = {
  distanceUnit: "km",
  powerDisplay: "watts",
  tempUnit: "c",
  powerSmoothingSec: 10,
  autoPauseEasy: false,
  cpMode: "auto",
  manualCpWatts: null,
  timeZone: "UTC",
  zoneBoundariesPct: [75, 85, 93, 100],
  changeSeq: 6,
};

/** The answers of the API for a signed-in user with shoes, routes, stretches and settings. */
export const prepareRoutes: Readonly<Record<string, Answer | ReadonlyArray<Answer>>> = {
  ...signedInRoutes,
  "/shoes": { status: 200, body: { version: 1, shoes: [sampleShoe, retiredShoe] } },
  "/routes": { status: 200, body: { version: 1, routes: [sampleRoute] } },
  "/stretches": { status: 200, body: { version: 1, stretches: [sampleStretch] } },
  "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
};

/** An outdoor run of 300 seconds that climbs north at 3.3 m/s, 0.1 m of altitude a second. */
export const gpsRun: RunSummary = {
  ...sampleRun,
  id: "run_gps_climb",
  sourceId: "watch:run_gps_climb",
  filename: "climb.lvrr",
  title: "Dike & tower",
  durationSec: 300,
  distanceM: 1000,
};

/** The samples of the GPS run, one per second. */
export const gpsDetail: RunDetailDocument = {
  version: 1,
  run: gpsRun,
  columns: {
    elapsedSec: Arr.makeBy(300, (index) => index),
    powerW: Arr.makeBy(300, (index) => 250 + (index % 10)),
    heartRateBpm: Arr.makeBy(300, () => 140),
    speedMps: Arr.makeBy(300, () => 3.3),
    cadenceSpm: Arr.makeBy(300, () => 180),
    altitudeM: Arr.makeBy(300, (index) => 10 + index / 10),
    distanceM: Arr.makeBy(300, (index) => index * 3.3356),
    lat: Arr.makeBy(300, (index) => 52 + index * 0.00003),
    lon: Arr.makeBy(300, () => 5),
  },
};

/** The answers of the API for the GPS run, with the stretches and settings of `prepareRoutes`. */
export const gpsRoutes: Readonly<Record<string, Answer>> = {
  "/runs": { status: 200, body: { version: 1, runs: [gpsRun] } },
  [`/runs/${gpsRun.id}`]: { status: 200, body: gpsDetail },
  "POST /stretches": { status: 200, body: { version: 1, stretch: sampleStretch } },
};

/** The Best Efforts of the user: two 1 km records, a 5 km record of last year, and a half. */
export const sampleRecords: RecordsDocument = {
  version: 1,
  year: 2026,
  distances: [
    {
      distanceM: 1000,
      allTime: [
        {
          distanceM: 1000,
          runId: "run_fast_km",
          elapsedSeconds: 201,
          date: "2025-06-01",
          avgPower: 360,
          avgHr: 172,
        },
        {
          distanceM: 1000,
          runId: sampleRun.id,
          elapsedSeconds: 214,
          date: "2026-10-15",
          avgPower: 340,
          avgHr: 168,
        },
      ],
      currentYear: [
        {
          distanceM: 1000,
          runId: sampleRun.id,
          elapsedSeconds: 214,
          date: "2026-10-15",
          avgPower: 340,
          avgHr: 168,
        },
      ],
    },
    {
      distanceM: 5000,
      allTime: [
        {
          distanceM: 5000,
          runId: "run_fast_5k",
          elapsedSeconds: 1170,
          date: "2025-09-20",
          avgPower: null,
          avgHr: null,
        },
      ],
      currentYear: [],
    },
    { distanceM: 21097, allTime: [], currentYear: [] },
  ],
};
