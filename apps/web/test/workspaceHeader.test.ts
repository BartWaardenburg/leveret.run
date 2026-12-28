import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { AppRoute } from "../src/app/routes.ts";
import { placeOf, workspaceHeader } from "../src/app/workspaceHeader.ts";

/** A header with one known readout, one without a value, and one estimate without a value. */
const Header = Html.component({
  name: "Header",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    workspaceHeader(h, {
      label: "Status",
      place: { section: "Runs", href: "/runs", page: "Morning reps" },
      note: "Tue 15 Dec",
      readouts: [
        { key: "elapsed", label: "Elapsed", value: "48:00" },
        { key: "distance", label: "Distance", value: "-" },
        { key: "load", label: "Load", value: { text: "-", estimated: true } },
      ],
      sync: "Offline",
    }),
});

describe("the workspace header", () => {
  it.effect("leaves out a readout without a value and names the sync state in text", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Header, {});
      yield* play
        .expect(HtmlLocator.role("region", { name: "Status" }))
        .toHaveText("RunsMorning repsTue 15 DecElapsed48:00Offline");
    }).pipe(Effect.provide(TestHost.layer())),
  );

  it("links a page to its section, and gives the first page of a section no link", () => {
    expect(placeOf(AppRoute.Trash())).toStrictEqual({
      section: "Runs",
      href: "/runs",
      page: "Trash",
    });
    expect(placeOf(AppRoute.Watch())).toStrictEqual({
      section: "Settings",
      href: "/settings",
      page: "Watch",
    });
    expect(placeOf(AppRoute.Runs())).toStrictEqual({ section: "Runs", href: null, page: null });
  });
});
