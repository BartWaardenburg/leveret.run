/**
 * The scrub channel: one point of a run or a route that the chart, the map
 * and the readouts share. A pointer move goes through this channel and not
 * through the model of a page, so a move draws only the marks that follow it.
 */
import * as Arr from "effect/Array";

/** Who chose a point. */
export type ScrubSource = "chart" | "map" | "strip" | "keys";

/** A chosen point: the sample index of a run, or the profile index of a route. */
export interface ScrubPoint {
  readonly index: number;
  readonly source: ScrubSource;
}

/** The texts of one point. `null` is a value that the point does not have. */
export interface ScrubReadout {
  readonly distance: string | null;
  readonly time: string | null;
  readonly pace: string | null;
  readonly power: string | null;
  readonly heartRate: string | null;
  readonly elevation: string | null;
  readonly grade: string | null;
  /** The name of the workout step. */
  readonly step: string | null;
}

/** Reads the texts of a point. */
export type ScrubDescriber = (index: number) => ScrubReadout;

type ScrubListener = (point: ScrubPoint | null) => void;

export interface ScrubChannel {
  readonly publish: (point: ScrubPoint | null) => void;
  /** Calls `listener` at most once per frame with the last point. The result ends the subscription. */
  readonly subscribe: (listener: ScrubListener) => () => void;
  readonly current: () => ScrubPoint | null;
  /** Sets the reader of the texts. The result removes that reader. */
  readonly describeWith: (describer: ScrubDescriber) => () => void;
  readonly describe: ScrubDescriber;
}

const EMPTY_READOUT: ScrubReadout = {
  distance: null,
  time: null,
  pace: null,
  power: null,
  heartRate: null,
  elevation: null,
  grade: null,
  step: null,
};

const SCRUB = "scrub";

const samePoint = (a: ScrubPoint | null, b: ScrubPoint | null): boolean =>
  a === b || (a !== null && b !== null && a.index === b.index && a.source === b.source);

const makeChannel = (onIdle: () => void): ScrubChannel => {
  const target = new EventTarget();
  let point: ScrubPoint | null = null;
  let describer: ScrubDescriber | null = null;
  let listeners = 0;
  const release = (): void => {
    if (listeners === 0 && describer === null) {
      point = null;
      onIdle();
    }
  };
  return {
    publish: (next) => {
      if (!samePoint(point, next)) {
        point = next;
        target.dispatchEvent(new Event(SCRUB));
      }
    },
    subscribe: (listener) => {
      let frame: number | null = null;
      const draw = (): void => {
        frame = null;
        listener(point);
      };
      const schedule = (): void => {
        frame ??= requestAnimationFrame(draw);
      };
      listeners += 1;
      target.addEventListener(SCRUB, schedule);
      if (point !== null) {
        schedule();
      }
      return () => {
        target.removeEventListener(SCRUB, schedule);
        if (frame !== null) {
          cancelAnimationFrame(frame);
        }
        listeners -= 1;
        release();
      };
    },
    current: () => point,
    describeWith: (next) => {
      describer = next;
      return () => {
        if (describer === next) {
          describer = null;
          release();
        }
      };
    },
    describe: (index) => (describer === null ? EMPTY_READOUT : describer(index)),
  };
};

const channels = new Map<string, ScrubChannel>();

/** The channel of a key: the id of a run, or `builder`. A channel without users leaves the page. */
export const scrubChannel = (key: string): ScrubChannel => {
  const known = channels.get(key);
  if (known !== undefined) {
    return known;
  }
  const channel = makeChannel(() => {
    if (channels.get(key) === channel) {
      channels.delete(key);
    }
  });
  channels.set(key, channel);
  return channel;
};

const joined = (parts: ReadonlyArray<string | null>): string =>
  Arr.join(
    Arr.filter(parts, (part) => part !== null),
    ", ",
  );

/** The two lines of the readout on the map. A route has no pace, so its second line is the ground. */
export const mapReadout = (
  readout: ScrubReadout,
): { readonly head: string; readonly detail: string } => {
  const effort = joined([readout.pace, readout.power, readout.heartRate]);
  return {
    head: joined([readout.distance, readout.time]),
    detail: effort === "" ? joined([readout.elevation, readout.grade]) : effort,
  };
};

/** The text of the chip on an elevation strip, such as `3.24 km, 34 m, +2.1%`. */
export const stripReadout = (readout: ScrubReadout): string =>
  joined([readout.distance, readout.elevation, readout.grade]);
