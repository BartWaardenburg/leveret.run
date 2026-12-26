import { expect, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, prepareRoutes, runDetail, sampleRun } from "./apiFake.ts";

const path = `/runs/${sampleRun.id}`;
const newer = { ...sampleRun, title: "Canal loop", changeSeq: 40 };
const api = apiRoutes({
  ...prepareRoutes,
  [path]: [
    { status: 200, body: runDetail },
    { status: 200, body: { ...runDetail, run: newer } },
  ],
  [`PATCH ${path}`]: {
    status: 409,
    body: { _tag: "@leveret/contract/ConflictError", message: "The run changed." },
  },
});

const page = Layer.mergeAll(
  Router.memory({ routes: AppRoute, url: path }),
  AtomRegistry.layer,
  api.layer,
).pipe(Layer.provideMerge(TestHtmlHost.layer()), Layer.provideMerge(TestHost.layer()));

const button = (name: string) => HtmlLocator.role("button", { name });

layer(page, { buildPerTest: true })("a conflict of a run edit", (it) => {
  it.effect("keeps the edit until the runner chooses a version", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      const versions = HtmlLocator.role("region", { name: "Changed elsewhere" });
      const actions = Locator.className("rr-rv-actions");
      yield* play.click(button("Edit run"));
      yield* play.type(HtmlLocator.label("Title"), "Tempo");
      yield* play.click(button("Save changes"));
      yield* play.expect(versions).toExist();
      for (const name of ["Edit run", "Delete run"]) {
        yield* play.expect(Locator.inside(actions, button(name))).toBeDisabled();
      }
      expect(Locator.textOf(play.root.get(versions))).toContain("Tempo");
      yield* play.click(button("Use newer values"));
      yield* play.expect(versions).toBeAbsent();
    }),
  );
});
