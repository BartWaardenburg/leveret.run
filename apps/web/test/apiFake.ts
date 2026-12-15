import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";

/** One answer of the fake API. */
interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** A fake of the API Worker and the URLs of the requests it received. */
interface ApiFake {
  readonly layer: Layer.Layer<HttpClient.HttpClient>;
  readonly requests: ReadonlyArray<string>;
}

/**
 * A fake of the API Worker. It gives the answers in order, then repeats the
 * last one, and records the URL of each request.
 */
export const apiAnswers = (first: Answer, ...rest: ReadonlyArray<Answer>): ApiFake => {
  const answers = [first, ...rest];
  const requests: Array<string> = [];
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const answer = answers[Math.min(requests.length, answers.length - 1)] ?? first;
        requests.push(request.url);
        return HttpClientResponse.fromWeb(
          request,
          Response.json(answer.body, { status: answer.status }),
        );
      }),
    ).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://api.test"))),
  );
  return { layer, requests };
};

/** A fake of the API Worker. It answers each request with one status and body. */
export const apiFake = (status: number, body: unknown): Layer.Layer<HttpClient.HttpClient> =>
  apiAnswers({ status, body }).layer;
