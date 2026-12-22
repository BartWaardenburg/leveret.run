/**
 * The routing service of the route builder: it snaps the control
 * waypoints to paths leg by leg, fills the elevation of a line, and
 * reports the state of the router. Without a Valhalla service each leg is
 * a straight line with a synthetic profile, so the builder works in every
 * stack (docs/architecture/decisions/0007-maps-and-routes.md).
 */
import { BadRequestError } from "@leveret/contract/Errors";
import {
  type ElevationProfile,
  type ElevationSource,
  MAX_ELEVATION_POINTS,
  MAX_ROUTE_WAYPOINTS,
  MIN_ROUTE_WAYPOINTS,
  type RouteCoordinate,
  type RouteElevationRequest,
  type RouteElevationResponse,
  type RouteLeg,
  type RoutePreference,
  ROUTING_DOCUMENT_VERSION,
  type RouterStatus,
  type RoutingFallbackReason,
  type SnapRouteRequest,
  type SnapRouteResponse,
} from "@leveret/contract/Routing";
import {
  cumulativeDistancesM,
  decodePolyline,
  elevationGainM,
  elevationLossM,
  elevationSamples,
  encodePolyline,
  type GeoPoint,
  haversineM,
  isEncodedPolyline,
  pathDistanceM,
  type ProfileSample,
  resampleProfile,
  simplifyPolyline,
  syntheticElevationM,
  WATCH_TOLERANCE_M,
} from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { directLeg, type LegLine } from "./direct.ts";
import {
  VALHALLA_ELEVATION_INTERVAL_M,
  type ValhallaClient,
  type ValhallaLeg,
  type ValhallaUnavailable,
} from "./valhalla.ts";

/** The longest straight distance between two waypoints, in metres. */
const MAX_LEG_M = 50_000;

/** The longest straight distance through all waypoints, in metres. */
const MAX_TOTAL_M = 200_000;

/** The number of legs that the service routes at the same time. */
const LEG_CONCURRENCY = 4;

/** The number of routed legs that the isolate keeps. */
const LEG_CACHE_SIZE = 500;

/** The routing calls of the API. */
export interface RouteService {
  readonly snap: (request: SnapRouteRequest) => Effect.Effect<SnapRouteResponse, BadRequestError>;
  readonly elevation: (
    request: RouteElevationRequest,
  ) => Effect.Effect<RouteElevationResponse, BadRequestError>;
  readonly status: Effect.Effect<RouterStatus>;
}

/** The legs of a route joined into one line. */
interface JoinedLine {
  readonly points: ReadonlyArray<GeoPoint>;
  readonly legs: ReadonlyArray<RouteLeg>;
}

/** A cache of routed legs that drops the leg used least recently when it is full. */
interface LegCache {
  readonly get: (key: string) => ValhallaLeg | undefined;
  readonly set: (key: string, leg: ValhallaLeg) => void;
}

const makeLegCache = (size: number): LegCache => {
  const legs = new Map<string, ValhallaLeg>();
  return {
    get: (key) => {
      const leg = legs.get(key);
      if (leg !== undefined) {
        legs.delete(key);
        legs.set(key, leg);
      }
      return leg;
    },
    set: (key, leg) => {
      legs.delete(key);
      legs.set(key, leg);
      if (legs.size > size) {
        const oldest = legs.keys().next();
        if (oldest.done !== true) {
          legs.delete(oldest.value);
        }
      }
    },
  };
};

/** The cache key of a leg: both ends rounded to 6 decimals, and the preference. */
const legKey = (from: GeoPoint, to: GeoPoint, preference: RoutePreference): string =>
  `${from.lat.toFixed(6)},${from.lon.toFixed(6)};${to.lat.toFixed(6)},${to.lon.toFixed(6)};${preference}`;

/** Each pair of waypoints next to each other. */
const legPairs = (
  waypoints: ReadonlyArray<RouteCoordinate>,
): ReadonlyArray<readonly [RouteCoordinate, RouteCoordinate]> => {
  const pairs: Array<readonly [RouteCoordinate, RouteCoordinate]> = [];
  for (let index = 1; index < waypoints.length; index += 1) {
    const from = waypoints[index - 1];
    const to = waypoints[index];
    if (from !== undefined && to !== undefined) {
      pairs.push([from, to]);
    }
  }
  return pairs;
};

/** The problem of a waypoint list, or `null` when the service can route it. */
const waypointProblem = (waypoints: ReadonlyArray<RouteCoordinate>): string | null => {
  if (waypoints.length < MIN_ROUTE_WAYPOINTS || waypoints.length > MAX_ROUTE_WAYPOINTS) {
    return `A route needs ${MIN_ROUTE_WAYPOINTS} to ${MAX_ROUTE_WAYPOINTS} waypoints.`;
  }
  const legs = Arr.map(legPairs(waypoints), ([from, to]) => haversineM(from, to));
  if (Arr.some(legs, (legM) => legM > MAX_LEG_M)) {
    return "Two waypoints next to each other are more than 50 km apart.";
  }
  const totalM = Arr.reduce(legs, 0, (sum, legM) => sum + legM);
  return totalM > MAX_TOTAL_M ? "The waypoints span more than 200 km." : null;
};

/** The legs joined into one line, without a duplicate point at each joint. */
const joinLegs = (legs: ReadonlyArray<LegLine>): JoinedLine => {
  const points: Array<GeoPoint> = [];
  const spans: Array<RouteLeg> = [];
  for (const leg of legs) {
    const startIndex = Math.max(0, points.length - 1);
    points.push(...(points.length === 0 ? leg.points : leg.points.slice(1)));
    spans.push({
      distanceM: pathDistanceM(leg.points),
      startIndex,
      endIndex: points.length - 1,
      snapped: leg.snapped,
    });
  }
  return { points, legs: spans };
};

/** The waypoints at their snapped positions: the first point and the last point of each leg. */
const snappedWaypoints = (line: JoinedLine): ReadonlyArray<RouteCoordinate> =>
  Arr.map(
    [line.legs[0]?.startIndex ?? 0, ...Arr.map(line.legs, (leg) => leg.endIndex)],
    (index): RouteCoordinate => {
      const point = line.points[index] ?? { lat: 0, lon: 0 };
      return { lat: point.lat, lon: point.lon };
    },
  );

/** The terrain samples of joined legs that all hold Valhalla elevations, or `null`. */
const legSamples = (
  legs: ReadonlyArray<LegLine>,
  line: JoinedLine,
): ReadonlyArray<ProfileSample> | null => {
  const along = cumulativeDistancesM(line.points);
  const samples: Array<ProfileSample> = [];
  for (const [index, leg] of legs.entries()) {
    const span = line.legs[index];
    if (leg.elevationM === null || span === undefined) {
      return null;
    }
    const startM = along[span.startIndex] ?? 0;
    const lengthM = (along[span.endIndex] ?? startM) - startM;
    for (const [step, elevationM] of leg.elevationM.entries()) {
      samples.push({
        distanceM: startM + Math.min(step * VALHALLA_ELEVATION_INTERVAL_M, lengthM),
        elevationM,
      });
    }
  }
  return samples;
};

/** The synthetic samples of a line: the deterministic elevation at each point. */
const syntheticSamples = (points: ReadonlyArray<GeoPoint>): ReadonlyArray<ProfileSample> =>
  elevationSamples(
    Arr.map(points, (point) => ({ ...point, ele: syntheticElevationM(point.lat, point.lon) })),
  );

/** The elevation profile of a line, its climb and descent, and whether the router failed. */
interface ProfileResult {
  readonly profile: ElevationProfile;
  readonly elevationGainM: number;
  readonly elevationLossM: number;
  readonly unavailable: boolean;
}

const tenths = (value: number): number => Math.round(value * 10) / 10;

/**
 * The profile of samples at the 30 m step, with its source. The climb and
 * the descent come from the samples before the resampling, so a peak
 * between two steps still counts.
 */
const measure = (
  samples: ReadonlyArray<ProfileSample>,
  source: ElevationSource,
  unavailable = false,
): ProfileResult => {
  const columns = resampleProfile(samples);
  const elevations = Arr.map(samples, (sample) => sample.elevationM);
  return {
    profile: {
      source,
      distanceM: Arr.fromIterable(columns.distanceM),
      elevationM: Arr.fromIterable(columns.elevationM),
    },
    elevationGainM: tenths(elevationGainM(elevations)),
    elevationLossM: tenths(elevationLossM(elevations)),
    unavailable,
  };
};

/**
 * The profile samples of a GPX file: the file elevation of each point of
 * the line, or no samples when the file has no elevation for each point.
 */
const fileProfile = (
  points: ReadonlyArray<GeoPoint>,
  heights: ReadonlyArray<number | null> | undefined,
): ReadonlyArray<ProfileSample> =>
  heights !== undefined && heights.length === points.length
    ? elevationSamples(
        Arr.map(points, (point, index) => ({ ...point, ele: heights[index] ?? null })),
      )
    : [];

/** Why an elevation profile is not terrain data, or `null` for terrain or file data. */
const elevationFallback = (
  result: ProfileResult,
  unconfigured: boolean,
): RoutingFallbackReason | null => {
  if (unconfigured && result.profile.source === "synthetic") {
    return "unconfigured";
  }
  return result.unavailable ? "unavailable" : null;
};

/** Builds the routing service on a Valhalla client, or on the direct router without one. */
export const makeRouteService = (options: {
  readonly valhalla: ValhallaClient | null;
}): RouteService => {
  const { valhalla } = options;
  const cache = makeLegCache(LEG_CACHE_SIZE);

  /** The terrain profile of a line from `/height`, or the synthetic profile when it fails. */
  const heightsProfile = (points: ReadonlyArray<GeoPoint>): Effect.Effect<ProfileResult> =>
    valhalla === null
      ? Effect.succeed(measure(syntheticSamples(points), "synthetic"))
      : valhalla.heights(points).pipe(
          Effect.map((samples) => measure(samples, "terrain")),
          Effect.catchTags({
            "@leveret/api/ValhallaLegFailed": () =>
              Effect.succeed(measure(syntheticSamples(points), "synthetic")),
            "@leveret/api/ValhallaUnavailable": () =>
              Effect.succeed(measure(syntheticSamples(points), "synthetic", true)),
          }),
        );

  /** One leg from the cache or from Valhalla. */
  const routedLeg = (
    client: ValhallaClient,
    from: GeoPoint,
    to: GeoPoint,
    preference: RoutePreference,
  ): Effect.Effect<LegLine, ValhallaUnavailable> => {
    const key = legKey(from, to, preference);
    const cached = cache.get(key);
    const leg =
      cached === undefined
        ? client
            .routeLeg(from, to, preference)
            .pipe(Effect.tap((routed) => Effect.sync(() => cache.set(key, routed))))
        : Effect.succeed(cached);
    return leg.pipe(
      Effect.map((routed): LegLine => ({
        points: routed.points,
        snapped: true,
        elevationM: routed.elevationM,
      })),
      Effect.catchTag("@leveret/api/ValhallaLegFailed", () => Effect.succeed(directLeg(from, to))),
    );
  };

  const directLegs = (waypoints: ReadonlyArray<RouteCoordinate>): ReadonlyArray<LegLine> =>
    Arr.map(legPairs(waypoints), ([from, to]) => directLeg(from, to));

  /**
   * The answer of a snap request for routed or direct legs. When `/height`
   * fails as a service, the whole answer falls back to direct legs, as for
   * a failed `/route` call.
   */
  const answer = (
    waypoints: ReadonlyArray<RouteCoordinate>,
    legs: ReadonlyArray<LegLine>,
    fallbackReason: RoutingFallbackReason | null,
    askHeights: boolean,
  ): Effect.Effect<SnapRouteResponse> =>
    Effect.gen(function* () {
      const line = joinLegs(legs);
      const terrain = legSamples(legs, line);
      const result: ProfileResult =
        terrain !== null
          ? measure(terrain, "terrain")
          : askHeights
            ? yield* heightsProfile(line.points)
            : measure(syntheticSamples(line.points), "synthetic");
      if (result.unavailable && Arr.some(legs, (leg) => leg.snapped)) {
        return yield* answer(waypoints, directLegs(waypoints), "unavailable", false);
      }
      return {
        version: ROUTING_DOCUMENT_VERSION,
        routingSource: Arr.some(legs, (leg) => leg.snapped) ? "valhalla" : "direct",
        fallbackReason: fallbackReason ?? (result.unavailable ? "unavailable" : null),
        waypoints: snappedWaypoints(line),
        polyline: encodePolyline(line.points),
        watchPolyline: encodePolyline(simplifyPolyline(line.points, WATCH_TOLERANCE_M)),
        legs: Arr.fromIterable(line.legs),
        distanceM: tenths(pathDistanceM(line.points)),
        elevationGainM: result.elevationGainM,
        elevationLossM: result.elevationLossM,
        elevation: result.profile,
      };
    });

  return {
    snap: (request) =>
      Effect.gen(function* () {
        const problem = waypointProblem(request.waypoints);
        if (problem !== null) {
          return yield* new BadRequestError({ message: problem });
        }
        if (valhalla === null) {
          return yield* answer(
            request.waypoints,
            directLegs(request.waypoints),
            "unconfigured",
            false,
          );
        }
        if (!request.snapToPaths) {
          return yield* answer(request.waypoints, directLegs(request.waypoints), null, true);
        }
        const routed = yield* Effect.forEach(
          legPairs(request.waypoints),
          ([from, to]) => routedLeg(valhalla, from, to, request.preference),
          { concurrency: LEG_CONCURRENCY },
        ).pipe(
          Effect.map((legs): ReadonlyArray<LegLine> | null => legs),
          Effect.catchTag("@leveret/api/ValhallaUnavailable", () => Effect.succeed(null)),
        );
        return routed === null
          ? yield* answer(request.waypoints, directLegs(request.waypoints), "unavailable", false)
          : yield* answer(request.waypoints, routed, null, true);
      }),
    elevation: (request) =>
      Effect.gen(function* () {
        if (!isEncodedPolyline(request.polyline)) {
          return yield* new BadRequestError({
            message: "The polyline is not a whole encoded line.",
          });
        }
        const points = decodePolyline(request.polyline);
        if (points.length < 2 || points.length > MAX_ELEVATION_POINTS) {
          return yield* new BadRequestError({
            message: `A line needs 2 to ${MAX_ELEVATION_POINTS} points.`,
          });
        }
        const fileSamples = fileProfile(points, request.elevationM);
        const result: ProfileResult =
          fileSamples.length >= 2 ? measure(fileSamples, "file") : yield* heightsProfile(points);
        return {
          version: ROUTING_DOCUMENT_VERSION,
          routingSource: result.profile.source === "terrain" ? "valhalla" : "direct",
          fallbackReason: elevationFallback(result, valhalla === null),
          elevationGainM: result.elevationGainM,
          elevationLossM: result.elevationLossM,
          elevation: result.profile,
        };
      }),
    status:
      valhalla === null
        ? Effect.succeed({
            version: ROUTING_DOCUMENT_VERSION,
            configured: false,
            state: "unconfigured",
          })
        : Effect.map(valhalla.status, (ready) => ({
            version: ROUTING_DOCUMENT_VERSION,
            configured: true,
            state: ready ? "ready" : "unavailable",
          })),
  };
};
