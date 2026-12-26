/** The confirmed range of a trim while its request is in flight, and after its answer. */
import { describe, expect, layer } from "@effect/vitest";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  type ApiFake,
  apiRoutes,
  bodiesOf,
  prepareRoutes,
  sent,
  workoutDetail,
  workoutRoutes,
  workoutRun,
} from "./apiFake.ts";
import { chart, chartHost, chartKey, dragSlots } from "./chartInput.ts";

const detailPath = `/runs/${workoutRun.id}`;
const button = (name: string) => HtmlLocator.role("button", { name });
const strip = HtmlLocator.role("region", { name: "Selected range" });
const confirm = HtmlLocator.role("group", { name: "Trim run" });
const badge = Locator.className("rr-trim-badge");

const services = (api: ApiFake) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: detailPath }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

const wanted = { startSec: 102, endSec: 400 };
const trimmedDetail: RunDetailDocument = {
  ...workoutDetail,
  run: { ...workoutRun, durationSec: 298, changeSeq: 2 },
  trim: wanted,
  canRestore: true,
};
const slow = (status: number, body: unknown): Answer => ({ status, body, delay: 1000 });
const refused = slow(400, {
  _tag: "@leveret/contract/BadRequestError",
  message: "Range refused.",
});
const trimmed = slow(200, trimmedDetail);

/** The run review with the trim of 102 s to 400 s in flight. */
const applyTrim = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* dragSlots(play, 27, 106);
  yield* play.click(button("Trim to selection"));
  yield* play.click(button("Apply trim"));
  yield* play.expect(button("Trimming")).toExist();
  return play;
});

type ReviewPlay = Effect.Success<typeof applyTrim>;

const answered = Effect.andThen(TestClock.adjust("1 second"), TestHost.settle);

/** What a runner can do on the page during the request. */
const actions = [
  { name: "a new selection", act: (play: ReviewPlay) => dragSlots(play, 53, 80) },
  {
    name: "a selection with the keys",
    act: (play: ReviewPlay) => play.fire(chart, "keydown", chartKey("End", true)),
  },
  { name: "the Clear button", act: (play: ReviewPlay) => play.fire(button("Clear"), "click") },
  {
    name: "Escape in the strip",
    act: (play: ReviewPlay) => play.fire(strip, "keydown", chartKey("Escape")),
  },
  {
    name: "the stretch sheet",
    act: (play: ReviewPlay) => play.fire(button("Save as stretch"), "click"),
  },
];

for (const { act, name } of actions) {
  describe(`${name} during a trim`, () => {
    const failing = apiRoutes({
      ...prepareRoutes,
      ...workoutRoutes,
      [`GET ${detailPath}`]: [
        { status: 200, body: workoutDetail },
        { status: 200, body: workoutDetail },
        { status: 200, body: trimmedDetail },
      ],
      [`POST ${detailPath}/trim`]: [refused, trimmed],
    });
    layer(services(failing), { buildPerTest: true })((it) => {
      it.effect("keeps the confirmed range for the retry after a refusal", () =>
        Effect.gen(function* () {
          const play = yield* applyTrim;
          yield* act(play);
          yield* play.expect(button("Trimming")).toExist();
          yield* play.expect(strip).toHaveAttribute("data-range", "102-400");
          yield* answered;
          yield* play.expect(HtmlLocator.role("alert")).toHaveText("Range not valid for this run");
          yield* play.expect(confirm).toExist();
          yield* play.expect(strip).toHaveAttribute("data-range", "102-400");
          yield* play.click(button("Apply trim"));
          yield* answered;
          yield* play.expect(badge).toExist();
          expect(yield* bodiesOf(sent(failing, "POST"))).toStrictEqual(
            Arr.makeBy(2, () => ({ ...wanted, baseChangeSeq: workoutRun.changeSeq })),
          );
        }),
      );
    });

    const saving = apiRoutes({
      ...prepareRoutes,
      ...workoutRoutes,
      [`GET ${detailPath}`]: [
        { status: 200, body: workoutDetail },
        { status: 200, body: trimmedDetail },
      ],
      [`POST ${detailPath}/trim`]: trimmed,
    });
    layer(services(saving), { buildPerTest: true })((it) => {
      it.effect("sends one trim and closes the strip after a success", () =>
        Effect.gen(function* () {
          const play = yield* applyTrim;
          yield* act(play);
          yield* play.expect(strip).toHaveAttribute("data-range", "102-400");
          yield* answered;
          yield* play.expect(badge).toHaveText("Trimmed (1:42–6:40)");
          yield* play.expect(strip).toBeAbsent();
          expect(yield* bodiesOf(sent(saving, "POST"))).toStrictEqual([
            { ...wanted, baseChangeSeq: workoutRun.changeSeq },
          ]);
        }),
      );
    });
  });
}

describe("a refused trim", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`POST ${detailPath}/trim`]: refused,
  });
  layer(services(api), { buildPerTest: true })((it) => {
    it.effect("accepts a new selection after the answer", () =>
      Effect.gen(function* () {
        const play = yield* applyTrim;
        yield* answered;
        yield* dragSlots(play, 53, 80);
        yield* play.expect(confirm).toBeAbsent();
        yield* play.expect(strip).toHaveAttribute("data-range", "200-302");
        yield* play.click(button("Clear"));
        yield* play.expect(strip).toBeAbsent();
      }),
    );
  });
});
