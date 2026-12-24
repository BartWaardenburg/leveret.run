/**
 * The writes that a client can repeat without a second item or a lost change:
 * the first plan, a route, a shoe and a stretch with an identifier of the
 * client, and the edit of a run or of the settings from a known change number.
 */
import { TrainingPlanDocument } from "@leveret/contract/Plan";
import { RouteListDocument, RouteResponse } from "@leveret/contract/Routes";
import { RunDetailDocument, UpdateRunResponse } from "@leveret/contract/Runs";
import { SettingsDocument } from "@leveret/contract/Settings";
import { ShoeListDocument, ShoeResponse } from "@leveret/contract/Shoes";
import { StretchListDocument, StretchResponse } from "@leveret/contract/Stretches";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApi, openPlanApiWith } from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";

const FULL = "full-token";
const OTHER = "other-token";

const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  body: unknown,
): Effect.Effect<S["Type"]> => Effect.orDie(Schema.decodeUnknownEffect(schema)(body));

const goalPlan = (name: string, baseRevision?: number) => ({
  goalRace: {
    name,
    date: "2027-03-14",
    distanceKm: 10,
    targetMinSec: 2400,
    targetMaxSec: 2400,
  },
  blockWeeks: [],
  adaptations: [],
  ...(baseRevision === undefined ? {} : { baseRevision }),
});

const ROUTE = {
  id: "client-route",
  name: "Loop",
  distanceM: 5000.25,
  elevationGainM: 10,
  shape: "loop",
  polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
};

const SHOE = { id: "client-shoe", brand: "Brand", model: "Model", startingKm: 12.5 };

describe("the first plan", () => {
  it.effect("stores with revision 0 only when no plan exists", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const first = yield* call(FULL, "PUT", "/plan", goalPlan("First", 0));
      expect(first.status).toBe(200);
      const second = yield* call(FULL, "PUT", "/plan", goalPlan("Second", 0));
      expect(second.status).toBe(409);
      const { plan } = yield* decode(
        TrainingPlanDocument,
        (yield* call(FULL, "GET", "/plan")).body,
      );
      expect(plan).toMatchObject({ goalRace: { name: "First" }, revision: 1 });
    }).pipe(Effect.scoped),
  );

  it.effect("answers a repeat of the stored plan without a new revision", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "PUT", "/plan", goalPlan("First", 0));
      const repeat = yield* call(FULL, "PUT", "/plan", goalPlan("First", 0));
      expect(repeat.status).toBe(200);
      expect((yield* decode(TrainingPlanDocument, repeat.body)).plan?.revision).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("still replaces each plan without a revision", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "PUT", "/plan", goalPlan("First"));
      expect((yield* call(FULL, "PUT", "/plan", goalPlan("Second"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );
});

describe("a route with an identifier of the client", () => {
  it.effect("is stored one time, also after a repeat", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const first = yield* call(FULL, "POST", "/routes", ROUTE);
      const repeat = yield* call(FULL, "POST", "/routes", ROUTE);
      expect([first.status, repeat.status]).toEqual([200, 200]);
      expect(repeat.body).toEqual(first.body);
      expect((yield* decode(RouteResponse, first.body)).route.id).toBe("client-route");
      const { routes } = yield* decode(
        RouteListDocument,
        (yield* call(FULL, "GET", "/routes")).body,
      );
      expect(routes).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts with other content, also in its preference", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "POST", "/routes", ROUTE);
      const renamed = yield* call(FULL, "POST", "/routes", { ...ROUTE, name: "Other" });
      const preferred = yield* call(FULL, "POST", "/routes", { ...ROUTE, preference: "trail" });
      expect([renamed.status, preferred.status]).toEqual([409, 409]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not come back after a delete", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "POST", "/routes", ROUTE);
      expect((yield* call(FULL, "DELETE", "/routes/client-route")).status).toBe(200);
      expect((yield* call(FULL, "POST", "/routes", ROUTE)).status).toBe(409);
      const { routes } = yield* decode(
        RouteListDocument,
        (yield* call(FULL, "GET", "/routes")).body,
      );
      expect(routes).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("reaches nothing of another user", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "POST", "/routes", ROUTE);
      const other = yield* call(OTHER, "POST", "/routes", { ...ROUTE, name: "Theirs" });
      expect(other.status).toBe(200);
      const { routes } = yield* decode(
        RouteListDocument,
        (yield* call(FULL, "GET", "/routes")).body,
      );
      expect(routes[0]?.name).toBe("Loop");
    }).pipe(Effect.scoped),
  );

  it.effect("needs an identifier of the contract", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      expect((yield* call(FULL, "POST", "/routes", { ...ROUTE, id: "a/b" })).status).toBe(400);
    }).pipe(Effect.scoped),
  );
});

describe("a shoe with an identifier of the client", () => {
  it.effect("is stored one time, and conflicts with other content", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const first = yield* call(FULL, "POST", "/shoes", SHOE);
      const repeat = yield* call(FULL, "POST", "/shoes", SHOE);
      const changed = yield* call(FULL, "POST", "/shoes", { ...SHOE, model: "Other" });
      expect([first.status, repeat.status, changed.status]).toEqual([200, 200, 409]);
      expect(repeat.body).toEqual(first.body);
      expect((yield* decode(ShoeResponse, first.body)).shoe.id).toBe("client-shoe");
      const { shoes } = yield* decode(ShoeListDocument, (yield* call(FULL, "GET", "/shoes")).body);
      expect(shoes).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts after the shoe is retired", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "POST", "/shoes", SHOE);
      yield* call(FULL, "PATCH", "/shoes/client-shoe", { retiredAt: 1_790_000_000_000 });
      expect((yield* call(FULL, "POST", "/shoes", SHOE)).status).toBe(409);
    }).pipe(Effect.scoped),
  );
});

describe("the edit of a run from a change number", () => {
  it.effect("answers with the run that the next read gives", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApiWith({ objects: new Map() });
      const startedAt = Date.parse("2026-12-21T07:00:00Z");
      const upload = yield* recordingUpload("run-1", "sr.none.1", startedAt);
      yield* call("watch-token", "PUT", "/runs/run-1/recording", upload);
      for (const patch of [{ title: "A" }, { powerSource: "watch" }]) {
        const edited = yield* call(FULL, "PATCH", "/runs/run-1", patch);
        const read = yield* call(FULL, "GET", "/runs/run-1");
        const { run } = yield* decode(UpdateRunResponse, edited.body);
        expect(run).toMatchObject(patch);
        expect((yield* decode(RunDetailDocument, read.body)).run).toEqual(run);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts when the run changed after it, and writes nothing", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      const first = yield* call(FULL, "PATCH", "/runs/run-1", { title: "A" });
      const { changeSeq } = (yield* decode(UpdateRunResponse, first.body)).run;
      const next = yield* call(FULL, "PATCH", "/runs/run-1", {
        title: "B",
        baseChangeSeq: changeSeq,
      });
      expect(next.status).toBe(200);
      const stale = yield* call(FULL, "PATCH", "/runs/run-1", {
        title: "A",
        baseChangeSeq: changeSeq,
      });
      expect(stale.status).toBe(409);
      const old = yield* call(FULL, "PATCH", "/runs/run-1", { note: "No number" });
      expect((yield* decode(UpdateRunResponse, old.body)).run).toMatchObject({
        title: "B",
        note: "No number",
      });
    }).pipe(Effect.scoped),
  );
});

const STRETCH = {
  id: "client-stretch",
  name: "Hill",
  distanceM: 650,
  elevationGainM: 18,
  avgGradePct: 2.8,
};

const FIRST_ATTEMPT = {
  runId: "run-1",
  date: "2026-12-21",
  elapsedSeconds: 168,
  averagePowerW: 290,
  averageHeartRateBpm: 160,
};

describe("the race mark of a run", () => {
  it.effect("goes back to automatic, and not together with a choice", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* call(FULL, "PATCH", "/runs/run-1", { isRace: true });
      const automatic = yield* call(FULL, "PATCH", "/runs/run-1", { raceMark: "automatic" });
      expect((yield* decode(UpdateRunResponse, automatic.body)).run).toMatchObject({
        isRace: false,
        raceMark: "automatic",
      });
      const both = yield* call(FULL, "PATCH", "/runs/run-1", {
        isRace: true,
        raceMark: "automatic",
      });
      expect(both.status).toBe(400);
    }).pipe(Effect.scoped),
  );
});

describe("a stretch with an identifier of the client", () => {
  it.effect("is stored one time, and conflicts with other content", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* call(FULL, "POST", "/routes", ROUTE);
      const body = { ...STRETCH, routeId: ROUTE.id, attempts: [FIRST_ATTEMPT] };
      const first = yield* call(FULL, "POST", "/stretches", body);
      const repeat = yield* call(FULL, "POST", "/stretches", body);
      const renamed = yield* call(FULL, "POST", "/stretches", { ...body, name: "Other" });
      const slower = yield* call(FULL, "POST", "/stretches", {
        ...body,
        attempts: [{ ...FIRST_ATTEMPT, elapsedSeconds: 200 }],
      });
      expect([first.status, repeat.status, renamed.status, slower.status]).toEqual([
        200, 200, 409, 409,
      ]);
      expect(repeat.body).toEqual(first.body);
      const { stretches } = yield* decode(
        StretchListDocument,
        (yield* call(FULL, "GET", "/stretches")).body,
      );
      expect(Arr.map(stretches, ({ id }) => id)).toEqual(["client-stretch"]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the stored stretch after its route and its run are deleted", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* call(FULL, "POST", "/routes", ROUTE);
      const body = { ...STRETCH, routeId: ROUTE.id, attempts: [FIRST_ATTEMPT] };
      yield* call(FULL, "POST", "/stretches", body);
      yield* call(FULL, "DELETE", `/routes/${ROUTE.id}`);
      yield* call(FULL, "DELETE", "/runs/run-1");
      const repeat = yield* call(FULL, "POST", "/stretches", body);
      expect(repeat.status).toBe(200);
      expect((yield* decode(StretchResponse, repeat.body)).stretch).toMatchObject({
        routeId: null,
        attempts: [],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("needs a route and a run that exist", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const noRoute = yield* call(FULL, "POST", "/stretches", { ...STRETCH, routeId: "none" });
      const noRun = yield* call(FULL, "POST", "/stretches", {
        ...STRETCH,
        attempts: [FIRST_ATTEMPT],
      });
      expect([noRoute.status, noRun.status]).toEqual([400, 400]);
    }).pipe(Effect.scoped),
  );
});

describe("the power source in the settings", () => {
  const manual = { cpMode: "manual", manualCpWatts: 270, manualCpSource: "pod" };
  for (const [name, patch, other] of [
    ["the power source", { powerSourceMode: "pod" }, { powerSourceMode: "watch" }],
    ["the source of a manual value", manual, { manualCpSource: "watch" }],
  ] as const) {
    it.effect(`repeats ${name} without a write, and refuses another one from an old number`, () =>
      Effect.gen(function* () {
        const { call } = yield* openPlanApi;
        const base = { baseChangeSeq: 0 };
        const first = yield* call(FULL, "PATCH", "/settings", { ...patch, ...base });
        expect(first.body).toMatchObject({ settings: patch });
        const repeat = yield* call(FULL, "PATCH", "/settings", { ...patch, ...base });
        expect(repeat).toEqual(first);
        const late = yield* call(FULL, "PATCH", "/settings", { ...other, ...base });
        expect(late.status).toBe(409);
        expect((yield* call(FULL, "GET", "/settings")).body).toEqual(first.body);
      }).pipe(Effect.scoped),
    );
  }
});

describe("the settings from a change number", () => {
  const settingsOf = (body: unknown) =>
    Effect.map(decode(SettingsDocument, body), ({ settings }) => settings);

  it.effect("conflict when another client changed them, and write nothing", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const first = yield* call(FULL, "PATCH", "/settings", { tempUnit: "f", baseChangeSeq: 0 });
      expect(first.status).toBe(200);
      const late = yield* call(FULL, "PATCH", "/settings", {
        distanceUnit: "mi",
        baseChangeSeq: 0,
      });
      expect(late.status).toBe(409);
      const stored = yield* settingsOf((yield* call(FULL, "GET", "/settings")).body);
      expect(stored).toMatchObject({ tempUnit: "f", distanceUnit: "km" });
      const next = yield* call(FULL, "PATCH", "/settings", {
        distanceUnit: "mi",
        baseChangeSeq: stored.changeSeq,
      });
      expect(next.status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("answer a repeat without a new number", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const patch = { cpMode: "manual", manualCpWatts: 260, baseChangeSeq: 0 };
      const first = yield* call(FULL, "PATCH", "/settings", patch);
      const repeat = yield* call(FULL, "PATCH", "/settings", patch);
      expect(repeat).toEqual(first);
    }).pipe(Effect.scoped),
  );

  it.effect("do not conflict after a new time zone", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const { changeSeq } = yield* settingsOf(
        (yield* call(FULL, "PATCH", "/settings", { tempUnit: "f" })).body,
      );
      yield* call(FULL, "PATCH", "/settings", { timeZone: "Europe/Amsterdam" });
      const next = yield* call(FULL, "PATCH", "/settings", {
        distanceUnit: "mi",
        baseChangeSeq: changeSeq,
      });
      expect(next.status).toBe(200);
      expect(yield* settingsOf(next.body)).toMatchObject({
        timeZone: "Europe/Amsterdam",
        distanceUnit: "mi",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("store the last time zone, also from an earlier read", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const { changeSeq } = yield* settingsOf(
        (yield* call(FULL, "PATCH", "/settings", { tempUnit: "f" })).body,
      );
      const zoneAfter = (timeZone: string) =>
        Effect.gen(function* () {
          const { body, status } = yield* call(FULL, "PATCH", "/settings", {
            timeZone,
            baseChangeSeq: changeSeq,
          });
          expect(status).toBe(200);
          return (yield* settingsOf(body)).timeZone;
        });
      expect(yield* zoneAfter("Europe/Amsterdam")).toBe("Europe/Amsterdam");
      expect(yield* zoneAfter("America/New_York")).toBe("America/New_York");
    }).pipe(Effect.scoped),
  );

  it.effect("still save without a number", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      yield* call(FULL, "PATCH", "/settings", { tempUnit: "f" });
      expect((yield* call(FULL, "PATCH", "/settings", { tempUnit: "c" })).status).toBe(200);
    }).pipe(Effect.scoped),
  );
});
