import * as Arr from "effect/Array";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Str from "effect/String";

/**
 * What a page can load. Each script is a file of this origin, and the `state`
 * script is data. The pages have `style` attributes and one `<style>`, so
 * inline styles stay possible. MapLibre reads its images through `blob:`
 * URLs. The tiles can come from the host of `MAP_TILES_URL`, which the web
 * Worker does not know, so a request can go to each `https` host.
 */
const CONTENT_SECURITY_POLICY = Arr.join(
  [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' https:",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ],
  "; ",
);

/**
 * The headers of each page. A page can hold the runs and the places of a
 * runner, so no cache keeps it, and no other site can show it in a frame.
 */
const PAGE_HEADERS = {
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cache-control": "private, no-store",
};

/**
 * A page answer with its headers. The router repeats the path of the request
 * in a redirect. A browser reads a path that starts with two slashes as the
 * name of another host, so the redirect starts with one slash.
 */
export const withPageHeaders = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const location = response.headers["location"];
  return HttpServerResponse.setHeaders(response, {
    ...PAGE_HEADERS,
    ...(location === undefined ? {} : { location: Str.replace(/^[/\\]+/u, "/")(location) }),
  });
};
