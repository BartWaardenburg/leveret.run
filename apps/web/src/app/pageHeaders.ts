import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Str from "effect/String";

/**
 * A page answer with its headers. The router repeats the path of the request
 * in a redirect. A browser reads a path that starts with two slashes as the
 * name of another host, so the redirect starts with one slash.
 */
export const withPageHeaders = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const location = response.headers["location"];
  return location === undefined
    ? response
    : HttpServerResponse.setHeader(response, "location", Str.replace(/^[/\\]+/u, "/")(location));
};
