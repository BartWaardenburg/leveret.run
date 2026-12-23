import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { AccountsStoreError } from "../src/auth/store.ts";
import { describeError } from "../src/errors/internalError.ts";

describe("the text of an error in the log", () => {
  it("has the name, the operation and the message", () => {
    const error = new AccountsStoreError({ operation: "d1.query", message: "D1_ERROR: locked" });
    expect(describeError(error)).toBe(
      "@leveret/api/AccountsStoreError (d1.query): D1_ERROR: locked",
    );
  });

  it("has the same parts for the plain object of a remote call", () => {
    expect(describeError({ _tag: "StoreError", operation: "sql.exec", message: "no table" })).toBe(
      "StoreError (sql.exec): no table",
    );
  });

  it("follows the causes, and names a repeated message one time", () => {
    const cause = { name: "Error", message: "The object is overloaded." };
    const call = {
      _tag: "RpcCallError",
      method: "listRuns",
      message: 'RPC call to "listRuns" failed: The object is overloaded.',
      cause,
    };
    expect(describeError(call)).toBe(
      "RpcCallError (listRuns); cause: Error: The object is overloaded.",
    );
  });

  it("ends for an error that is its own cause", () => {
    const error: { name: string; message: string; cause?: unknown } = {
      name: "LoopError",
      message: "again",
    };
    error.cause = { name: "OtherError", message: "elsewhere", cause: error };
    expect(describeError(error)).toContain("OtherError: elsewhere");
  });

  it("leaves out the URL of a request", () => {
    const request = HttpClientRequest.get("https://weather.example/52.1/5.1?key=abc");
    const error = new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request,
        cause: { name: "TypeError", message: "No answer from https://weather.example/52.1/5.1" },
      }),
    });
    const text = describeError(error);
    expect(text).toContain("Transport error");
    expect(text).toContain("TypeError: No answer from <url>");
    expect(text).not.toMatch(/52\.1|key=abc/u);
  });

  it.effect("leaves out the quote of a text that is not JSON", () =>
    Effect.gen(function* () {
      const cause = yield* Effect.promise(() =>
        new Response("heart-rate-171").json().then(
          () => null,
          (error: unknown) => error,
        ),
      );
      expect(String(cause)).toContain("heart-rate-171");
      const text = describeError({
        _tag: "ReadError",
        message: `Not read: ${String(cause)}`,
        cause,
      });
      expect(text).toBe("ReadError; cause: SyntaxError");
    }),
  );

  it("leaves out the query of a URL without a scheme", () => {
    const failed = (url: string) =>
      describeError({ name: "FetchError", message: `GET ${url} failed` });
    expect(failed("/v1/weather?lat=52.1&lon=5.1")).toBe(
      "FetchError: GET /v1/weather?<query> failed",
    );
    expect(failed("weather.example/v1?lat=52.1")).toBe(
      "FetchError: GET weather.example/v1?<query> failed",
    );
    expect(describeError({ name: "SqlError", message: "near ? in x = ? OR y = 1" })).toBe(
      "SqlError: near ? in x = ? OR y = 1",
    );
  });

  it("reads each reason of an Effect cause", () => {
    const error = new AccountsStoreError({ operation: "d1.query", message: "locked" });
    const text = "@leveret/api/AccountsStoreError (d1.query): locked";
    expect(describeError(Cause.fail(error))).toBe(text);
    expect(describeError(Cause.die(error))).toBe(text);
    expect(describeError({ name: "RpcError", message: "failed", cause: Cause.fail(error) })).toBe(
      `RpcError: failed; cause: ${text}`,
    );
    expect(describeError(Cause.combine(Cause.fail(error), Cause.die("late")))).toBe(
      `[${text}, late]`,
    );
    expect(describeError(Cause.interrupt(1))).toBe("Interrupt");
  });

  it("follows the errors of an aggregate", () => {
    const quote = new SyntaxError('"heart-rate-171" is not valid JSON');
    const error = new AggregateError([{ name: "Error", message: "first" }, quote], "Two failed");
    expect(describeError(error)).toBe(
      "AggregateError: Two failed; causes: [Error: first, SyntaxError]",
    );
  });

  it("ends for an aggregate that holds itself many times", () => {
    const errors: Array<unknown> = [];
    const error = { name: "AggregateError", message: "again", errors };
    errors.push(...Arr.makeBy(100, () => error));
    const text = describeError(error);
    expect(text).toContain("97 more]");
    expect(text.length).toBeLessThan(20_000);
  });

  it("takes a value that is no error", () => {
    expect(describeError("late")).toBe("late");
    expect(describeError(null)).toBe("null");
    expect(describeError({})).toBe("Unknown error");
  });
});
