/**
 * The writes that a client can repeat without a second item or a lost change:
 * the first plan, a route and a shoe with an identifier of the client, and the
 * edit of a run from a known change number.
 */
import { TrainingPlanDocument } from "@leveret/contract/Plan";
import { RouteListDocument, RouteResponse } from "@leveret/contract/Routes";
import { UpdateRunResponse } from "@leveret/contract/Runs";
import { ShoeListDocument, ShoeResponse } from "@leveret/contract/Shoes";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApi } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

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
