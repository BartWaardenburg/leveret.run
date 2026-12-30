/**
 * The Valhalla client of the routing service. It routes one leg between two
 * waypoints, reads the heights of a line, and checks that the service
 * answers. The transport is a function, so a test gives a fake and the
 * Worker gives `fetch` (docs/architecture/decisions/0007-maps-and-routes.md).
 */
import type { RoutePreference } from "@leveret/contract/Routing";
import {
  decodePolyline,
  encodePolyline,
  type GeoPoint,
  haversineM,
  type ProfileSample,
} from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The longest time that one Valhalla call may take. */
const VALHALLA_TIMEOUT_MS = 4000;

/** The distance between two elevation samples that Valhalla returns, in metres. */
export const VALHALLA_ELEVATION_INTERVAL_M = 30;

/** The service did not answer: a transport error, a timeout, or a 5xx answer. */
export class ValhallaUnavailable extends Schema.TaggedError<ValhallaUnavailable>()(
  "@leveret/api/ValhallaUnavailable",
  { message: Schema.String },
) {}

/** The service answered with an error for one request: no route, or no path near a point. */
class ValhallaLegFailed extends Schema.TaggedError<ValhallaLegFailed>()(
  "@leveret/api/ValhallaLegFailed",
  { message: Schema.String },
) {}

/** The status code and the JSON body of one Valhalla answer. */
export interface ValhallaReply {
  readonly status: number;
  readonly body: unknown;
}

/** The Valhalla endpoints that the client calls. */
export type ValhallaPath = "/route" | "/height" | "/status";

/** One call to Valhalla: a `POST` with a JSON body, or a `GET` when the body is `null`. */
export type ValhallaSend = (
  path: ValhallaPath,
  body: unknown,
) => Effect.Effect<ValhallaReply, ValhallaUnavailable>;

/** One routed leg: the points of the path, its length, and the elevation every 30 m when known. */
export interface ValhallaLeg {
  readonly points: ReadonlyArray<GeoPoint>;
  readonly distanceM: number;
  readonly elevationM: ReadonlyArray<number> | null;
}

/** The calls of the routing service to Valhalla. */
export interface ValhallaClient {
  readonly routeLeg: (
    from: GeoPoint,
    to: GeoPoint,
    preference: RoutePreference,
  ) => Effect.Effect<ValhallaLeg, ValhallaLegFailed | ValhallaUnavailable>;
  readonly heights: (
    points: ReadonlyArray<GeoPoint>,
  ) => Effect.Effect<ReadonlyArray<ProfileSample>, ValhallaLegFailed | ValhallaUnavailable>;
  readonly status: Effect.Effect<boolean>;
}

/**
 * The costing options of each preference. `pedestrian` keeps to paved paths
 * and roads. `trail` prefers tracks and hiking paths up to difficulty 3.
 */
const COSTING_OPTIONS: Readonly<Record<RoutePreference, Readonly<Record<string, number>>>> = {
  pedestrian: { use_tracks: 0.2, walkway_factor: 1, max_hiking_difficulty: 1 },
  trail: { use_tracks: 1, walkway_factor: 0.8, max_hiking_difficulty: 3, use_living_streets: 0.3 },
};

/** The radius around a waypoint in which Valhalla looks for a path, in metres. */
const SNAP_RADIUS_M = 25;

/**
 * The largest distance between a waypoint and the end of its leg, in metres.
 * Valhalla takes the nearest path when no path is inside the radius, also
 * when that path is kilometres away.
 */
const MAX_SNAP_M = 50;

const RouteReply = Schema.Struct({
  trip: Schema.Struct({
    legs: Schema.Array(
      Schema.Struct({
        shape: Schema.String,
        summary: Schema.Struct({ length: Schema.Finite }),
        elevation: Schema.optional(Schema.Array(Schema.NullOr(Schema.Finite))),
      }),
    ),
  }),
});

const HeightReply = Schema.Struct({
  range_height: Schema.Array(Schema.Tuple([Schema.Finite, Schema.NullOr(Schema.Finite)])),
});

const decodeRouteReply = Schema.decodeUnknownEffect(RouteReply);
const decodeHeightReply = Schema.decodeUnknownEffect(HeightReply);

/** The answer body of a successful call, or the failure that its status code means. */
const okBody = (
  reply: ValhallaReply,
  what: string,
): Effect.Effect<unknown, ValhallaLegFailed | ValhallaUnavailable> => {
  if (reply.status >= 200 && reply.status < 300) {
    return Effect.succeed(reply.body);
  }
  return reply.status >= 500
    ? Effect.fail(
        new ValhallaUnavailable({ message: `Valhalla ${what} answered ${reply.status}.` }),
      )
    : Effect.fail(new ValhallaLegFailed({ message: `Valhalla ${what} answered ${reply.status}.` }));
};

/** Options for `makeValhallaClient`. */
interface ValhallaClientOptions {
  /** Maximum milliseconds to wait for one Valhalla call. Defaults to 4 000 ms. */
  readonly timeoutMs?: number;
}

/** One call with the timeout of the client. A timeout means the service is unavailable. */
const call = (
  send: ValhallaSend,
  path: ValhallaPath,
  body: unknown,
  timeoutMs: number,
): Effect.Effect<ValhallaReply, ValhallaUnavailable> =>
  send(path, body).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new ValhallaUnavailable({
            message: `Valhalla ${path} took more than ${Math.round(timeoutMs / 1000)} s.`,
          }),
        ),
    }),
  );

/** The known elevations of a leg, or `null` when Valhalla gave none or a gap. */
const legElevations = (
  values: ReadonlyArray<number | null> | undefined,
): ReadonlyArray<number> | null => {
  if (values === undefined || values.length === 0) {
    return null;
  }
  const known = Arr.filter(values, (value): value is number => value !== null);
  return known.length === values.length ? known : null;
};

/** Tells if a routed line starts and ends near its two waypoints. */
const reachesWaypoints = (
  points: ReadonlyArray<GeoPoint>,
  from: GeoPoint,
  to: GeoPoint,
): boolean => {
  const first = points[0];
  const last = points.at(-1);
  return (
    first !== undefined &&
    last !== undefined &&
    haversineM(first, from) <= MAX_SNAP_M &&
    haversineM(last, to) <= MAX_SNAP_M
  );
};

/** The Valhalla client on a transport. */
export const makeValhallaClient = (
  send: ValhallaSend,
  options: ValhallaClientOptions = {},
): ValhallaClient => {
  const timeoutMs = options.timeoutMs ?? VALHALLA_TIMEOUT_MS;
  return {
    routeLeg: (from, to, preference) =>
      Effect.gen(function* () {
        const reply = yield* call(
          send,
          "/route",
          {
            locations: [
              { lat: from.lat, lon: from.lon, type: "break", radius: SNAP_RADIUS_M },
              { lat: to.lat, lon: to.lon, type: "break", radius: SNAP_RADIUS_M },
            ],
            costing: "pedestrian",
            costing_options: { pedestrian: COSTING_OPTIONS[preference] },
            directions_type: "none",
            units: "kilometers",
            elevation_interval: VALHALLA_ELEVATION_INTERVAL_M,
          },
          timeoutMs,
        );
        const body = yield* okBody(reply, "route");
        const decoded = yield* decodeRouteReply(body).pipe(
          Effect.mapError(
            (error) =>
              new ValhallaUnavailable({ message: `Valhalla route body: ${error.message}` }),
          ),
        );
        const leg = decoded.trip.legs[0];
        const points = leg === undefined ? [] : decodePolyline(leg.shape, 6);
        if (leg === undefined || points.length < 2) {
          return yield* new ValhallaLegFailed({
            message: "Valhalla returned no path for the leg.",
          });
        }
        if (!reachesWaypoints(points, from, to)) {
          return yield* new ValhallaLegFailed({
            message: "The path ends too far from a waypoint.",
          });
        }
        return {
          points,
          distanceM: leg.summary.length * 1000,
          elevationM: legElevations(leg.elevation),
        };
      }),
    heights: (points) =>
      Effect.gen(function* () {
        const reply = yield* call(
          send,
          "/height",
          {
            encoded_polyline: encodePolyline(points, 5),
            shape_format: "polyline5",
            resample_distance: VALHALLA_ELEVATION_INTERVAL_M,
            height_precision: 1,
            range: true,
          },
          timeoutMs,
        );
        const body = yield* okBody(reply, "height");
        const decoded = yield* decodeHeightReply(body).pipe(
          Effect.mapError(
            (error) =>
              new ValhallaUnavailable({ message: `Valhalla height body: ${error.message}` }),
          ),
        );
        const samples = Arr.getSomes(
          Arr.map(decoded.range_height, ([distanceM, elevationM]) =>
            elevationM === null ? Option.none() : Option.some({ distanceM, elevationM }),
          ),
        );
        if (samples.length < decoded.range_height.length || samples.length === 0) {
          return yield* new ValhallaLegFailed({ message: "Valhalla has no height for the line." });
        }
        return samples;
      }),
    status: Effect.suspend(() =>
      call(send, "/status", null, timeoutMs).pipe(
        Effect.map((reply) => reply.status >= 200 && reply.status < 300),
        Effect.orElseSucceed(() => false),
      ),
    ),
  };
};

const errorText = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : String(error);

const isValhallaUnavailable = Schema.is(ValhallaUnavailable);

/**
 * Normalizes any typed transport failure (such as a Durable Object RPC error)
 * or defect into `ValhallaUnavailable` so the routing service falls back cleanly.
 */
export const normalizeValhallaSend =
  <E, R>(
    raw: (path: ValhallaPath, body: unknown) => Effect.Effect<ValhallaReply, E, R>,
    run: <A, E2>(effect: Effect.Effect<A, E2, R>) => Effect.Effect<A, E2>,
  ): ValhallaSend =>
  (path, body) =>
    raw(path, body).pipe(
      Effect.mapError((error) =>
        isValhallaUnavailable(error)
          ? error
          : new ValhallaUnavailable({ message: `Valhalla ${path} failed: ${errorText(error)}` }),
      ),
      Effect.catchDefect((defect) =>
        Effect.fail(
          new ValhallaUnavailable({ message: `Valhalla ${path} defect: ${errorText(defect)}` }),
        ),
      ),
      run,
    );

/** The transport to a Valhalla service at `baseUrl` over an HTTP client. */
export const fetchValhallaSend =
  (baseUrl: string, client: HttpClient.HttpClient): ValhallaSend =>
  (path, body) =>
    client
      .execute(
        body === null
          ? HttpClientRequest.get(`${baseUrl}${path}`).pipe(HttpClientRequest.acceptJson)
          : HttpClientRequest.post(`${baseUrl}${path}`).pipe(
              HttpClientRequest.acceptJson,
              HttpClientRequest.bodyJsonUnsafe(body),
            ),
      )
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.json, (json): ValhallaReply => ({
            status: response.status,
            body: json,
          })),
        ),
        Effect.mapError(
          (error) =>
            new ValhallaUnavailable({ message: `Valhalla ${path} failed: ${error.message}` }),
        ),
      );
