import { BadRequestError } from "@leveret/contract/Errors";
import {
  RouteElevationResponse,
  RouterStatus,
  type SnapRouteRequest,
  SnapRouteResponse,
} from "@leveret/contract/Routing";
import { decodePolyline, encodePolyline, type GeoPoint } from "@leveret/models/Route";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { DatabaseSync } from "node:sqlite";
import { makeApiRoutes } from "../src/http/routes.ts";
import { apiRoutes } from "./support/stubBackend.ts";
import { routingConfig } from "../src/routing/config.ts";
import { makeRouteService } from "../src/routing/service.ts";
import {
  makeValhallaClient,
  normalizeValhallaSend,
  type ValhallaPath,
  type ValhallaReply,
  type ValhallaSend,
  ValhallaUnavailable,
} from "../src/routing/valhalla.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";

/** Public places in Amsterdam: Dam, Westerkerk, Vondelpark entrance, Rijksmuseum. */
const DAM = { lat: 52.3731, lon: 4.8926 };
const WESTERKERK = { lat: 52.3747, lon: 4.8841 };
const VONDELPARK = { lat: 52.3615, lon: 4.8785 };
const RIJKSMUSEUM = { lat: 52.36, lon: 4.8852 };

const Json = Schema.fromJsonString(Schema.Unknown);
const Location = Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite });
const RouteBody = Schema.Struct({ locations: Schema.Tuple([Location, Location]) });
const HeightBody = Schema.Struct({ encoded_polyline: Schema.String });

/** The fake Valhalla path of a leg: the two ends and a point beside the middle. */
const fakeShape = (from: GeoPoint, to: GeoPoint): ReadonlyArray<GeoPoint> => [
  from,
  { lat: (from.lat + to.lat) / 2 + 0.0005, lon: (from.lon + to.lon) / 2 },
  to,
];

interface FakeValhalla {
  readonly send: ValhallaSend;
  readonly calls: Array<ValhallaPath>;
}

/** The options of the fake Valhalla. */
interface FakeOptions {
  readonly failLeg?: GeoPoint;
  readonly nearestPath?: { readonly waypoint: GeoPoint; readonly path: GeoPoint };
  readonly down?: boolean;
  readonly heightStatus?: number;
  readonly legElevation?: boolean;
}

/** The fake `/height` answer: `heightStatus` when set, else a height every 30 m. */
const heightReply = (options: FakeOptions, body: unknown) =>
  Effect.gen(function* () {
    if (options.heightStatus !== undefined) {
      return { status: options.heightStatus, body: { error: "height failed" } };
    }
    const { encoded_polyline } = yield* Effect.orDie(Schema.decodeUnknownEffect(HeightBody)(body));
    const points = decodePolyline(encoded_polyline);
    return {
      status: 200,
      body: { range_height: Arr.map(points, (_, index) => [index * 30, 5 + (index % 2) * 4]) },
    };
  });

/** The fake `/route` answer: 400 for a leg from `failLeg`, else the fake path of the leg. */
const routeReply = (options: FakeOptions, body: unknown) =>
  Effect.gen(function* () {
    const { locations } = yield* Effect.orDie(Schema.decodeUnknownEffect(RouteBody)(body));
    const [from, to] = locations;
    const fails =
      options.failLeg !== undefined &&
      from.lat === options.failLeg.lat &&
      from.lon === options.failLeg.lon;
    if (fails) {
      return { status: 400, body: { error_code: 171, error: "No suitable edges near location" } };
    }
    const { nearestPath } = options;
    const onPath = (point: GeoPoint): GeoPoint =>
      nearestPath !== undefined &&
      point.lat === nearestPath.waypoint.lat &&
      point.lon === nearestPath.waypoint.lon
        ? nearestPath.path
        : point;
    const leg = {
      shape: encodePolyline(fakeShape(onPath(from), onPath(to)), 6),
      summary: { length: 1.2 },
      ...(options.legElevation === false ? {} : { elevation: [2, 6, 10, 6] }),
    };
    const reply: ValhallaReply = { status: 200, body: { trip: { legs: [leg] } } };
    return reply;
  });

/**
 * A fake Valhalla on the transport seam. `failLeg` answers 400 for a leg
 * that starts at that point. `nearestPath` gives the place on a path that
 * Valhalla takes for one waypoint. `down` fails every call as a transport error.
 * `heightStatus` sets the status of each `/height` answer, and
 * `legElevation: false` gives each routed leg no elevation.
 */
const fakeValhalla = (options: FakeOptions = {}): FakeValhalla => {
  const calls: Array<ValhallaPath> = [];
  const send: ValhallaSend = (path, body) =>
    Effect.gen(function* () {
      calls.push(path);
      if (options.down === true) {
        return yield* new ValhallaUnavailable({ message: "connection refused" });
      }
      if (path === "/status") {
        return { status: 200, body: {} };
      }
      return yield* path === "/height" ? heightReply(options, body) : routeReply(options, body);
    });
  return { send, calls };
};

const request = (waypoints: ReadonlyArray<GeoPoint>, snapToPaths = true): SnapRouteRequest => ({
  waypoints,
  preference: "pedestrian",
  snapToPaths,
});

describe("the routing service", () => {
  it.effect("joins snapped legs without a duplicate point at each joint", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla();
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK, VONDELPARK]));
      expect(answer.routingSource).toBe("valhalla");
      expect(answer.fallbackReason).toBeNull();
      const points = decodePolyline(answer.polyline);
      expect(points).toHaveLength(5);
      expect(answer.legs).toHaveLength(2);
      expect(answer.legs[0]).toMatchObject({ startIndex: 0, endIndex: 2, snapped: true });
      expect(answer.legs[1]).toMatchObject({ startIndex: 2, endIndex: 4, snapped: true });
      for (let index = 1; index < points.length; index += 1) {
        expect(points[index]).not.toStrictEqual(points[index - 1]);
      }
      expect(answer.elevation.source).toBe("terrain");
      expect(answer.elevation.distanceM).toHaveLength(answer.elevation.elevationM.length);
      expect(answer.waypoints).toStrictEqual([DAM, WESTERKERK, VONDELPARK]);
      expect(decodePolyline(answer.watchPolyline).length).toBeLessThanOrEqual(points.length);
      yield* Schema.decodeEffect(SnapRouteResponse)(answer);
    }),
  );

  it.effect("gives one failed leg a direct line and keeps the other leg snapped", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla({ failLeg: WESTERKERK });
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK, VONDELPARK]));
      expect(Arr.map(answer.legs, (leg) => leg.snapped)).toStrictEqual([true, false]);
      expect(answer.routingSource).toBe("valhalla");
      expect(answer.fallbackReason).toBeNull();
      // The direct leg has no Valhalla elevation, so the service asks `/height` for the line.
      expect(answer.elevation.source).toBe("terrain");
      expect(valhalla.calls).toContain("/height");
    }),
  );

  it.effect("draws a leg straight when the nearest path is more than 50 m from a waypoint", () =>
    Effect.gen(function* () {
      const snapAt = (northM: number) => {
        const path = { lat: VONDELPARK.lat + northM / 111_195, lon: VONDELPARK.lon };
        const valhalla = fakeValhalla({ nearestPath: { waypoint: VONDELPARK, path } });
        const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
        return service.snap(request([DAM, WESTERKERK, VONDELPARK, RIJKSMUSEUM]));
      };
      const near = yield* snapAt(45);
      expect(Arr.map(near.legs, (leg) => leg.snapped)).toStrictEqual([true, true, true]);
      const far = yield* snapAt(3000);
      // Both legs of the far waypoint are straight, and the route goes through the waypoint.
      expect(Arr.map(far.legs, (leg) => leg.snapped)).toStrictEqual([true, false, false]);
      expect(far.waypoints[2]).toStrictEqual(VONDELPARK);
      expect(far.routingSource).toBe("valhalla");
      expect(far.fallbackReason).toBeNull();
    }),
  );

  it.effect("answers direct and unavailable when the service fails", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla({ down: true });
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK, VONDELPARK]));
      expect(answer.routingSource).toBe("direct");
      expect(answer.fallbackReason).toBe("unavailable");
      expect(answer.elevation.source).toBe("synthetic");
      expect(Arr.every(answer.legs, (leg) => !leg.snapped)).toBe(true);
      const status = yield* service.status;
      expect(status).toStrictEqual({ version: 1, configured: true, state: "unavailable" });
    }),
  );

  it.effect("answers direct for every leg when `/height` fails as a service", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla({ legElevation: false, heightStatus: 503 });
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK, VONDELPARK]));
      expect(valhalla.calls).toContain("/height");
      expect(answer.routingSource).toBe("direct");
      expect(answer.fallbackReason).toBe("unavailable");
      expect(answer.elevation.source).toBe("synthetic");
      expect(Arr.map(answer.legs, (leg) => leg.snapped)).toStrictEqual([false, false]);
      // The direct line holds a point at least every 50 m, not the 3 points of a fake leg.
      expect(decodePolyline(answer.polyline).length).toBeGreaterThan(answer.distanceM / 50);
    }),
  );

  it.effect("keeps the snapped legs when `/height` has no heights for the line", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla({ legElevation: false, heightStatus: 400 });
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK]));
      expect(answer.routingSource).toBe("valhalla");
      expect(answer.fallbackReason).toBeNull();
      expect(answer.elevation.source).toBe("synthetic");
      expect(Arr.map(answer.legs, (leg) => leg.snapped)).toStrictEqual([true]);
    }),
  );

  it.effect("refuses a cut or foreign polyline in an elevation request", () =>
    Effect.gen(function* () {
      const service = makeRouteService({ valhalla: null });
      const line = encodePolyline([DAM, WESTERKERK, VONDELPARK]);
      for (const polyline of [Str.slice(0, -1)(line), `${line}!`, `${line} `]) {
        const refused = yield* Effect.flip(service.elevation({ polyline }));
        expect(Schema.is(BadRequestError)(refused), polyline).toBe(true);
      }
      const whole = yield* service.elevation({ polyline: line });
      expect(whole.elevation.source).toBe("synthetic");
    }),
  );

  it.effect("answers direct and unconfigured without a client", () =>
    Effect.gen(function* () {
      const service = makeRouteService({ valhalla: null });
      const answer = yield* service.snap(request([DAM, WESTERKERK, VONDELPARK]));
      expect(answer.routingSource).toBe("direct");
      expect(answer.fallbackReason).toBe("unconfigured");
      expect(answer.elevation.source).toBe("synthetic");
      // Each direct leg has a point at least every 50 m.
      const points = decodePolyline(answer.polyline);
      expect(points.length).toBeGreaterThan(answer.distanceM / 50);
      expect(yield* service.status).toStrictEqual({
        version: 1,
        configured: false,
        state: "unconfigured",
      });
    }),
  );

  it.effect("keeps the legs in the isolate, so a moved waypoint costs 2 calls", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla();
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      yield* service.snap(request([DAM, WESTERKERK, VONDELPARK, RIJKSMUSEUM]));
      expect(Arr.filter(valhalla.calls, (path) => path === "/route")).toHaveLength(3);
      const moved = { lat: VONDELPARK.lat + 0.001, lon: VONDELPARK.lon };
      yield* service.snap(request([DAM, WESTERKERK, moved, RIJKSMUSEUM]));
      expect(Arr.filter(valhalla.calls, (path) => path === "/route")).toHaveLength(5);
      expect(Arr.filter(valhalla.calls, (path) => path === "/height")).toHaveLength(0);
    }),
  );

  it.effect("asks heights for direct legs when the runner turns snapping off", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla();
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const answer = yield* service.snap(request([DAM, WESTERKERK], false));
      expect(answer.routingSource).toBe("direct");
      expect(answer.fallbackReason).toBeNull();
      expect(answer.elevation.source).toBe("terrain");
      expect(valhalla.calls).toStrictEqual(["/height"]);
    }),
  );

  it.effect("treats a call longer than 4 s as a service failure", () =>
    Effect.gen(function* () {
      const slow: ValhallaSend = () => Effect.never;
      const service = makeRouteService({ valhalla: makeValhallaClient(slow) });
      const fiber = yield* Effect.forkChild(service.snap(request([DAM, WESTERKERK])));
      yield* TestClock.adjust("4 seconds");
      const answer = yield* Fiber.join(fiber);
      expect(answer.fallbackReason).toBe("unavailable");
      expect(answer.routingSource).toBe("direct");
    }),
  );

  it.effect("refuses a waypoint list outside the limits with BadRequestError", () =>
    Effect.gen(function* () {
      const service = makeRouteService({ valhalla: null });
      const refused = (waypoints: ReadonlyArray<GeoPoint>) =>
        Effect.map(Effect.flip(service.snap(request(waypoints))), (error) =>
          Schema.is(BadRequestError)(error),
        );
      expect(yield* refused([DAM])).toBe(true);
      expect(yield* refused(Arr.makeBy(51, (index) => ({ lat: 52 + index * 0.001, lon: 5 })))).toBe(
        true,
      );
      // Amsterdam to Groningen is about 145 km in one leg.
      expect(yield* refused([DAM, { lat: 53.2194, lon: 6.5665 }])).toBe(true);
      // Five legs of about 44 km stay under the leg limit and pass the total limit.
      expect(yield* refused(Arr.makeBy(6, (index) => ({ lat: 51 + index * 0.4, lon: 5 })))).toBe(
        true,
      );
    }),
  );

  it.effect("keeps the heights of a GPX file and asks none from the router", () =>
    Effect.gen(function* () {
      const valhalla = fakeValhalla();
      const service = makeRouteService({ valhalla: makeValhallaClient(valhalla.send) });
      const line = [DAM, WESTERKERK, VONDELPARK];
      const answer = yield* service.elevation({
        polyline: encodePolyline(line),
        elevationM: [1, 9, 2],
      });
      expect(answer.elevation.source).toBe("file");
      expect(answer.elevationGainM).toBeCloseTo(8, 6);
      expect(valhalla.calls).toHaveLength(0);
      const terrain = yield* service.elevation({ polyline: encodePolyline(line) });
      expect(terrain.elevation.source).toBe("terrain");
      expect(terrain.routingSource).toBe("valhalla");
      const refused = yield* Effect.flip(service.elevation({ polyline: encodePolyline([DAM]) }));
      expect(Schema.is(BadRequestError)(refused)).toBe(true);
    }),
  );
});

describe("the routing endpoints", () => {
  it.effect("require a session", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(apiRoutes.pipe(Layer.provide(HttpServer.layerServices)), {
        disableLogger: true,
      });
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const endpoints: ReadonlyArray<readonly [string, string]> = [
        ["POST", "/routes/snap"],
        ["POST", "/routes/elevation"],
        ["GET", "/routes/router"],
      ];
      for (const [method, path] of endpoints) {
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost${path}`, {
              method,
              headers: { "content-type": "application/json" },
              ...(method === "POST" ? { body: "{}" } : {}),
            }),
          ),
        );
        expect(response.status, path).toBe(401);
      }
    }),
  );

  it.effect("answer a signed-in runner with the direct router", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(makeSqliteBackend(makeMemorySql(db))).pipe(
          Layer.provide(HttpServer.layerServices),
        ),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const call = (method: string, path: string, body?: unknown) =>
        Effect.gen(function* () {
          const text =
            body === undefined ? undefined : yield* Schema.encodeUnknownEffect(Json)(body);
          return yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost${path}`, {
                method,
                headers: { authorization: "Bearer full-token", "content-type": "application/json" },
                ...(text === undefined ? {} : { body: text }),
              }),
            ),
          );
        });
      const snapped = yield* call("POST", "/routes/snap", request([DAM, WESTERKERK, VONDELPARK]));
      expect(snapped.status).toBe(200);
      const snap = yield* Schema.decodeUnknownEffect(SnapRouteResponse)(
        yield* Effect.promise(() => snapped.json()),
      );
      expect(snap.fallbackReason).toBe("unconfigured");

      const refused = yield* call("POST", "/routes/snap", request([DAM]));
      expect(refused.status).toBe(400);

      const elevation = yield* call("POST", "/routes/elevation", {
        polyline: encodePolyline([DAM, WESTERKERK]),
      });
      const profile = yield* Schema.decodeUnknownEffect(RouteElevationResponse)(
        yield* Effect.promise(() => elevation.json()),
      );
      expect(profile.elevation.source).toBe("synthetic");

      const router = yield* call("GET", "/routes/router");
      const status = yield* Schema.decodeUnknownEffect(RouterStatus)(
        yield* Effect.promise(() => router.json()),
      );
      expect(status.state).toBe("unconfigured");
    }),
  );
});

describe("the routing configuration", () => {
  const read = (env: Readonly<Record<string, string>>) =>
    routingConfig.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))));

  it.effect("selects the direct router without a URL or image and trims values", () =>
    Effect.gen(function* () {
      expect(yield* read({})).toStrictEqual({ valhallaUrl: null, valhallaImage: null });
      expect(yield* read({ VALHALLA_URL: "  ", VALHALLA_IMAGE: "  " })).toStrictEqual({
        valhallaUrl: null,
        valhallaImage: null,
      });
      expect(yield* read({ VALHALLA_URL: "http://localhost:8002/" })).toStrictEqual({
        valhallaUrl: "http://localhost:8002",
        valhallaImage: null,
      });
      expect(yield* read({ VALHALLA_URL: "https://valhalla.example.org" })).toStrictEqual({
        valhallaUrl: "https://valhalla.example.org",
        valhallaImage: null,
      });
      expect(yield* read({ VALHALLA_IMAGE: " leveret-valhalla:20261230 " })).toStrictEqual({
        valhallaUrl: null,
        valhallaImage: "leveret-valhalla:20261230",
      });
    }),
  );

  it.effect("applies a custom timeout on makeValhallaClient", () =>
    Effect.gen(function* () {
      const slow = makeValhallaClient(() => Effect.never, { timeoutMs: 20 });
      const legFiber = yield* Effect.forkChild(
        slow.routeLeg(VONDELPARK, RIJKSMUSEUM, "pedestrian"),
      );
      yield* TestClock.adjust("25 millis");
      const exit = yield* Fiber.await(legFiber);
      expect(Exit.isFailure(exit)).toBe(true);
      const statusFiber = yield* Effect.forkChild(slow.status);
      yield* TestClock.adjust("25 millis");
      expect(yield* Fiber.join(statusFiber)).toBe(false);
    }),
  );

  it.effect(
    "falls back cleanly when a Durable Object RPC call rejects with a typed error or defect",
    () =>
      Effect.gen(function* () {
        class SimulatedRpcError extends Schema.TaggedError<SimulatedRpcError>()(
          "SimulatedRpcError",
          { message: Schema.String },
        ) {}

        const rpcErrorSend = normalizeValhallaSend(
          () => Effect.fail(new SimulatedRpcError({ message: "Durable Object reset" })),
          (effect) => effect,
        );
        const defectSend = normalizeValhallaSend(
          () => Effect.die("unexpected DO crash"),
          (effect) => effect,
        );

        for (const send of [rpcErrorSend, defectSend]) {
          const service = makeRouteService({ valhalla: makeValhallaClient(send) });
          const snapped = yield* service.snap({
            waypoints: [VONDELPARK, RIJKSMUSEUM],
            preference: "pedestrian",
            snapToPaths: true,
          });
          expect(snapped.fallbackReason).toBe("unavailable");
          expect(snapped.legs[0]?.snapped).toBe(false);
          const status = yield* service.status;
          expect(status.state).toBe("unavailable");
        }
      }),
  );

  it.effect("stops on a URL that is not http: or https:", () =>
    Effect.gen(function* () {
      for (const url of ["localhost:8002", "ftp://valhalla.example.org", "valhalla"]) {
        const exit = yield* Effect.exit(read({ VALHALLA_URL: url }));
        expect(Exit.hasDies(exit), url).toBe(true);
      }
    }),
  );
});
