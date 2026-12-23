/**
 * The largest request body for a path of the API. The API Worker and the web
 * Worker hold a whole body in memory, so each of them refuses a larger one
 * with 413 before it reads the rest.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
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

const decodePath = Option.liftThrowable(decodeURIComponent);

const UPLOAD_RECORDING_PATH = /^\/runs\/[^/]+\/recording$/u;

/**
 * Canonicalizes an API request path for limit and route checks. It strips
 * query and fragment parts, percent-decodes once, drops semicolon path
 * parameters, resolves dot segments, collapses duplicate and trailing slashes,
 * and lowercases the result. Malformed percent-encoding returns `Option.none()`.
 */
export const canonicalApiPath = (path: string): Option.Option<string> => {
  const [withoutQuery] = Str.split(/[?#]/u)(path);
  return Option.map(decodePath(withoutQuery), (decoded) => {
    const segments: Array<string> = [];
    for (const rawSegment of Str.split("/")(Str.toLowerCase(decoded))) {
      const [segment] = Str.split(";")(rawSegment);
      if (segment === "" || segment === ".") {
        continue;
      }
      if (segment === "..") {
        segments.pop();
        continue;
      }
      segments.push(segment);
    }
    return `/${Arr.join(segments, "/")}`;
  });
};

/**
 * The limit in bytes for `path`, the request path of the API with or without a
 * query. Malformed percent-encoding fails closed to `MAX_AUTH_BODY_BYTES`.
 */
export const maxBodyBytes = (path: string): number =>
  Option.match(canonicalApiPath(path), {
    onNone: () => MAX_AUTH_BODY_BYTES,
    onSome: (canonical) => {
      if (canonical === "/auth" || Str.startsWith("/auth/")(canonical)) {
        return MAX_AUTH_BODY_BYTES;
      }
      return Str.startsWith("/imports/")(canonical) || UPLOAD_RECORDING_PATH.test(canonical)
        ? MAX_UPLOAD_BODY_BYTES
        : MAX_DOCUMENT_BODY_BYTES;
    },
  });
