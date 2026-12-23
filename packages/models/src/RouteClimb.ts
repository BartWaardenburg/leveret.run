/**
 * The climb of each part of a route, for the splits of a race plan
 * (docs/architecture/decisions/0007-maps-and-routes.md). The parts together
 * have the climb of `elevationGainM` in `Route.ts`.
 */
import { CLIMB_THRESHOLD_M, type ElevationColumns } from "./Route.ts";

/** One climb that counts: where it starts, where it ends, and its height, in metres. */
interface Climb {
  readonly fromM: number;
  readonly toM: number;
  readonly gainM: number;
}

/** The climbs of a profile that pass the threshold above the last low point. */
const climbsOf = ({ distanceM, elevationM }: ElevationColumns): ReadonlyArray<Climb> => {
  const climbs: Array<Climb> = [];
  let low: { readonly atM: number; readonly elevationM: number } | null = null;
  for (const [index, elevation] of elevationM.entries()) {
    const atM = distanceM[index];
    if (atM === undefined) {
      break;
    }
    // The last sample at the low height is the foot of the climb, so a flat part before it has no climb.
    if (low === null || elevation <= low.elevationM) {
      low = { atM, elevationM: elevation };
    } else if (elevation - low.elevationM >= CLIMB_THRESHOLD_M) {
      climbs.push({ fromM: low.atM, toM: atM, gainM: elevation - low.elevationM });
      low = { atM, elevationM: elevation };
    }
  }
  return climbs;
};

/** The share of a climb between two distances, from 0 to 1. */
const shareBetween = ({ fromM, toM }: Climb, startM: number, endM: number): number =>
  toM <= fromM ? 0 : Math.max(0, Math.min(toM, endM) - Math.max(fromM, startM)) / (toM - fromM);

/**
 * The climb of each part of a race over a route, in metres. `endsM` has the
 * end of each part. The last end is the length of the race, and the profile
 * stretches to it, because a measured line never has the exact race length.
 */
export const climbPerPart = (
  profile: ElevationColumns,
  endsM: ReadonlyArray<number>,
): ReadonlyArray<number> => {
  const raceM = endsM[endsM.length - 1] ?? 0;
  const lineM = profile.distanceM[profile.distanceM.length - 1] ?? 0;
  const scale = raceM > 0 ? lineM / raceM : 0;
  const climbs = climbsOf(profile);
  const perPart: Array<number> = [];
  let startM = 0;
  for (const endM of endsM) {
    let gainM = 0;
    for (const climb of climbs) {
      gainM += climb.gainM * shareBetween(climb, startM * scale, endM * scale);
    }
    perPart.push(gainM);
    startM = endM;
  }
  return perPart;
};
