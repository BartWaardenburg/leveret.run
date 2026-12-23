/**
 * The largest request body for a path of the API. The API Worker and the web
 * Worker hold a whole body in memory, so each of them refuses a larger one
 * with 413 before it reads the rest.
 */
import * as Str from "effect/String";

const KIB = 1024;
const MIB = 1024 * KIB;

/** The sign-in and the pairing of a watch. A caller needs no session for most of them. */
export const MAX_AUTH_BODY_BYTES = 64 * KIB;

/** The other documents. The largest is a change of 200 scheduled runs with a workout each. */
export const MAX_DOCUMENT_BODY_BYTES = 8 * MIB;

/**
 * The upload of runs. One Strava import batch carries at most
 * `MAX_STRAVA_BATCH_BASE64_LENGTH` (32 MiB of base64 text, about 24 MiB of
 * raw files), leaving headroom for JSON fields and framing under 40 MiB.
 */
export const MAX_UPLOAD_BODY_BYTES = 40 * MIB;

/** The limit in bytes for `path`, the path of the API without a query. */
export const maxBodyBytes = (path: string): number => {
  if (Str.startsWith("/auth/")(path)) {
    return MAX_AUTH_BODY_BYTES;
  }
  return Str.startsWith("/imports/")(path) || Str.endsWith("/recording")(path)
    ? MAX_UPLOAD_BODY_BYTES
    : MAX_DOCUMENT_BODY_BYTES;
};
