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

/**
 * The sign-in, the pairing of a watch and the passkeys of an account. A caller
 * needs no session for most of the sign-in.
 */
export const MAX_AUTH_BODY_BYTES = 64 * KIB;

/** The other documents. The largest is a change of 200 scheduled runs with a workout each. */
export const MAX_DOCUMENT_BODY_BYTES = 8 * MIB;

/**
 * The upload of runs. One Strava import batch carries at most
 * `MAX_STRAVA_BATCH_BASE64_LENGTH` (32 MiB of base64 text, about 24 MiB of
 * raw files), leaving headroom for JSON fields and framing under 40 MiB.
 */
export const MAX_UPLOAD_BODY_BYTES = 40 * MIB;

/** The paths that get `MAX_AUTH_BODY_BYTES`, with each path below them. */
const AUTH_PATHS: ReadonlyArray<string> = ["/auth", "/account/passkeys"];

const decodePath = Option.liftThrowable(decodeURIComponent);

/**
 * Splits a request path on raw `/` boundaries before decoding each segment,
 * preserving encoded slashes inside route parameters (such as `:runId`).
 * Drops semicolon path parameters, resolves dot segments, collapses empty
 * segments, and lowercases each segment. Malformed percent-encoding returns
 * `Option.none()`.
 */
const canonicalSegments = (path: string): Option.Option<ReadonlyArray<string>> => {
  const [withoutQuery] = Str.split(/[?#]/u)(path);
  const segments: Array<string> = [];
  for (const rawSegment of Str.split("/")(withoutQuery)) {
    const decoded = decodePath(rawSegment);
    if (Option.isNone(decoded)) {
      return Option.none();
    }
    const [segment] = Str.split(";")(Str.toLowerCase(decoded.value));
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return Option.some(segments);
};

const joinCanonical = (segments: ReadonlyArray<string>): string =>
  Str.replace(/\/{2,}/gu, "/")(`/${Arr.join(segments, "/")}`);

/**
 * Canonicalizes an API request path for limit and route checks. It strips
 * query and fragment parts, percent-decodes each segment once, drops semicolon
 * path parameters, resolves dot segments, collapses duplicate and trailing
 * slashes, and lowercases the result. Malformed percent-encoding returns
 * `Option.none()`.
 */
export const canonicalApiPath = (path: string): Option.Option<string> =>
  Option.map(canonicalSegments(path), joinCanonical);

/**
 * The limit in bytes for `path`, the request path of the API with or without a
 * query. Malformed percent-encoding fails closed to `MAX_AUTH_BODY_BYTES`.
 */
export const maxBodyBytes = (path: string): number =>
  Option.match(canonicalSegments(path), {
    onNone: () => MAX_AUTH_BODY_BYTES,
    onSome: (segments) => {
      const canonical = joinCanonical(segments);
      if (
        Arr.some(AUTH_PATHS, (root) => canonical === root || Str.startsWith(`${root}/`)(canonical))
      ) {
        return MAX_AUTH_BODY_BYTES;
      }
      if (
        Str.startsWith("/imports/")(canonical) ||
        (segments.length === 3 && segments[0] === "runs" && segments[2] === "recording")
      ) {
        return MAX_UPLOAD_BODY_BYTES;
      }
      return MAX_DOCUMENT_BODY_BYTES;
    },
  });
