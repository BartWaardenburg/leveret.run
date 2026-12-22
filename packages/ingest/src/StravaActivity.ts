/**
 * Reads one activity file of a Strava export into a run summary: a FIT or
 * GPX file, plain or gzip-compressed.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { parseFitBuffer, type ParsedRun } from "./FitParser.ts";
import { gpxActivityType, isGpxRunType, parseGpxText } from "./GpxParser.ts";
import { decompressBytes } from "./Zip.ts";

/** The activity file has a type that the import does not read, or its content does not parse. */
export class StravaActivityError extends Schema.TaggedError<StravaActivityError>()(
  "@leveret/ingest/StravaActivityError",
  {
    message: Schema.String,
  },
) {}

/** The activity file declares a sport that is not a run, for example a GPX track of a ride. */
export class StravaNotRunError extends Schema.TaggedError<StravaNotRunError>()(
  "@leveret/ingest/StravaNotRunError",
  {
    activityType: Schema.String,
    message: Schema.String,
  },
) {}

const UTF8 = new TextDecoder("utf-8");

/** The format of an activity file from its name: `fit` or `gpx`, and whether it is gzip-compressed. */
export const activityFileFormat = (
  path: string,
): { readonly format: "fit" | "gpx"; readonly gzip: boolean } | null => {
  const lower = Str.toLowerCase(path);
  const gzip = Str.endsWith(".gz")(lower);
  const base = gzip ? Str.slice(0, -3)(lower) : lower;
  if (Str.endsWith(".fit")(base)) {
    return { format: "fit", gzip };
  }
  if (Str.endsWith(".gpx")(base)) {
    return { format: "gpx", gzip };
  }
  return null;
};

/**
 * Parses the bytes of the activity file at `path`. A GPX file has no
 * device identifier, so its source identifier is `strava:<activityId>` when
 * the activity id is known. A GPX file whose `<type>` is not a run fails
 * with `StravaNotRunError`. A GPX file without a type parses as a run.
 */
export const parseStravaActivityFile = (
  path: string,
  bytes: Uint8Array,
  activityId: string | null,
): Effect.Effect<ParsedRun, StravaActivityError | StravaNotRunError> =>
  Effect.gen(function* () {
    const kind = activityFileFormat(path);
    if (kind === null) {
      return yield* new StravaActivityError({ message: "Only FIT and GPX files can be imported." });
    }
    const raw = kind.gzip
      ? yield* decompressBytes(bytes, "gzip").pipe(
          Effect.mapError((error) => new StravaActivityError({ message: error.message })),
        )
      : bytes;
    if (kind.format === "fit") {
      return yield* parseFitBuffer(raw).pipe(
        Effect.mapError(
          (error) => new StravaActivityError({ message: `Invalid FIT file: ${error.message}` }),
        ),
      );
    }
    const xml = UTF8.decode(raw);
    const declaredType = gpxActivityType(xml);
    if (declaredType !== null && !isGpxRunType(declaredType)) {
      return yield* new StravaNotRunError({
        activityType: declaredType,
        message: `${declaredType} is not a run.`,
      });
    }
    return yield* parseGpxText(xml, activityId === null ? undefined : `strava:${activityId}`).pipe(
      Effect.mapError(
        (error) => new StravaActivityError({ message: `Invalid GPX file: ${error.message}` }),
      ),
    );
  });
