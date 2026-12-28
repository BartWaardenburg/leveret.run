import type { RunDeleteEffect, RunTrashItem } from "@leveret/contract/Runs";
import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  apiRoutes,
  prepareRoutes,
  runDetail,
  sampleRun,
  sampleSettings,
  sampleShoe,
  sent,
  urlsOf,
} from "./apiFake.ts";

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api, testProbe).pipe(
    Layer.provideMerge(TestHtmlHost.layer()),
    Layer.provideMerge(TestHost.layer()),
  );

const open = HtmlPlay.make(App, Router.props(AppRoute));
const button = (name: string) => HtmlLocator.role("button", { name });
const confirm = HtmlLocator.role("dialog", { name: "Delete run" });
const inConfirm = (name: string) => Locator.inside(confirm, button(name));

const ok = (body: unknown): Answer => ({ status: 200, body });

const shoeRun = { ...sampleRun, shoeId: sampleShoe.id };

const effect: RunDeleteEffect = {
  version: 1,
  runId: sampleRun.id,
  trashDays: 30,
  recordDistancesM: [5000, 21097],
  stretchAttempts: 2,
  weekLoad: { before: 210.4, after: 142.2 },
  criticalPower: {
    before: { watts: 288, powerSource: "pod" },
    after: { watts: 281, powerSource: "pod" },
  },
  scheduledRunId: "scheduled_1",
};

const EFFECT_PATH = `/runs/${sampleRun.id}/delete-effect`;
const RESTORE_PATH = `POST /trash/runs/${sampleRun.id}/restore`;

const item: RunTrashItem = {
  id: sampleRun.id,
  filename: sampleRun.filename,
  startedAt: Date.parse("2026-12-20T07:00:00Z"),
  localDate: "2026-12-20",
  timeZone: "UTC",
  distanceM: 12_345,
  durationSec: 3725,
  changeSeq: 8,
  deletedAt: Date.parse("2026-12-22T09:00:00Z"),
  purgeAfter: Date.parse("2027-01-21T09:00:00Z"),
  daysLeft: 29,
};

const deleteRoutes = {
  ...prepareRoutes,
  [`/runs/${sampleRun.id}`]: ok({ ...runDetail, run: shoeRun }),
  [EFFECT_PATH]: ok(effect),
  [`DELETE /runs/${sampleRun.id}`]: ok({
    version: 1,
    deletedRunId: sampleRun.id,
    changeSeq: 8,
  }),
  [RESTORE_PATH]: ok({ version: 1, run: sampleRun }),
};

const conflict: Answer = {
  status: 409,
  body: {
    _tag: "@leveret/contract/ConflictError",
    message: "This run was imported again after the delete.",
  },
};

/** The cells of each body row of the table with `name`. */
const rowsOf = (play: Effect.Success<typeof open>, name: string) =>
  Arr.map(
    play.root.all(
      Locator.inside(
        HtmlLocator.role("table", { name }),
        Locator.inside(Locator.tag("tbody"), Locator.tag("tr")),
      ),
    ),
    (row) => Arr.map(row.children ?? [], (cell) => Locator.textOf(cell)),
  );

const deleteRun = (play: Effect.Success<typeof open>) =>
  Effect.gen(function* () {
    yield* play.click(button("Delete run"));
    yield* play.click(inConfirm("Delete run"));
    yield* play.expect(HtmlLocator.role("heading", { name: "Runs", level: 1 })).toExist();
  });

describe("the delete of a run", () => {
  const api = apiRoutes(deleteRoutes);
  layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })("with Undo", (it) => {
    it.effect("shows what changes and the time in Trash before the delete", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(button("Delete run")).toExist();
        expect(urlsOf(api.requests)).not.toContain(`http://api.test${EFFECT_PATH}`);
        yield* play.click(button("Delete run"));
        yield* play
          .expect(confirm)
          .toHaveText(/Moves to Trash for 30 days, then removed for good\./u);
        const noteId = play.root.get(confirm).attrs?.["aria-describedby"];
        yield* play
          .expect(Locator.attr("id", String(noteId)))
          .toHaveText("Moves to Trash for 30 days, then removed for good.");
        yield* play.expect(HtmlLocator.role("table", { name: "Changes" })).toExist();
        expect(rowsOf(play, "Changes")).toStrictEqual([
          ["PR (5 km, Half marathon)", "\u22122"],
          ["CP (W) Pod", "\u22127"],
          ["Week load", "\u221268"],
          ["Shoe (km)", "\u221212.35"],
          ["Stretch attempts", "\u22122"],
          ["Planned run", "Not done"],
        ]);
        expect(sent(api, "DELETE")).toStrictEqual([]);
      }),
    );

    it.effect("restores the run with Undo and moves the focus to the run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* deleteRun(play);
        yield* play.expect(Locator.text("Run deleted.")).toExist();
        yield* play.click(button("Undo"));
        yield* play.expect(Locator.text("Run restored.")).toExist();
        yield* play.expect(Locator.text("Run deleted.")).toBeAbsent();
        const link = HtmlLocator.role("link", { name: "Open run" });
        yield* play.expect(link).toBeFocused();
        expect(play.root.get(link).attrs?.["href"]).toBe(`/runs/${sampleRun.id}`);
        expect(urlsOf(sent(api, "POST"))).toStrictEqual([
          `http://api.test/trash/runs/${sampleRun.id}/restore`,
        ]);
        // Each write names the version that the runner saw.
        expect(Arr.map(sent(api, "DELETE"), ({ query }) => query)).toStrictEqual([
          `baseChangeSeq=${sampleRun.changeSeq}`,
        ]);
        expect(Arr.map(sent(api, "POST"), ({ query }) => query)).toStrictEqual(["baseChangeSeq=8"]);
      }),
    );
  });

  const small = apiRoutes({
    ...deleteRoutes,
    [`/runs/${sampleRun.id}`]: ok(runDetail),
    [EFFECT_PATH]: ok({
      version: 1,
      runId: sampleRun.id,
      trashDays: 30,
      recordDistancesM: [],
      stretchAttempts: 0,
      weekLoad: { before: 0, after: 0 },
      criticalPower: {
        before: { watts: 288, powerSource: "pod" },
        after: { watts: 288, powerSource: "pod" },
      },
    }),
    [RESTORE_PATH]: conflict,
  });
  layer(appTest(`/runs/${sampleRun.id}`, small.layer), { buildPerTest: true })(
    "of a run that changes nothing else",
    (it) => {
      it.effect("shows the time in Trash without a table", () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* play.click(button("Delete run"));
          yield* play.expect(confirm).toHaveText(/Trash for 30 days/u);
          yield* play.expect(Locator.inside(confirm, Locator.text("Loading"))).toBeAbsent();
          yield* play.expect(HtmlLocator.role("table", { name: "Changes" })).toBeAbsent();
        }),
      );

      it.effect("tells why Undo failed and keeps the button", () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* deleteRun(play);
          yield* play.click(button("Undo"));
          yield* play
            .expect(HtmlLocator.role("alert"))
            .toHaveText("This run was imported again after the delete.");
          yield* play.expect(button("Undo")).toBeDisabled(false);
          yield* play.expect(button("Undo")).toBeFocused();
        }),
      );
    },
  );

  const unread = apiRoutes({
    ...deleteRoutes,
    [EFFECT_PATH]: {
      status: 500,
      body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
    },
  });
  layer(appTest(`/runs/${sampleRun.id}`, unread.layer), { buildPerTest: true })(
    "without a summary",
    (it) => {
      it.effect("still deletes the run", () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* play.click(button("Delete run"));
          yield* play.expect(confirm).toHaveText(/Changes not available\./u);
          yield* play.click(inConfirm("Delete run"));
          yield* play.expect(Locator.text("Run deleted.")).toExist();
        }),
      );
    },
  );
});

for (const { name, after, change } of [
  { name: "no critical power", after: undefined, change: "Unavailable" },
  {
    name: "the critical power of another power source",
    after: { watts: 274.6, powerSource: "watch" },
    change: "275 Watch",
  },
]) {
  describe(`a delete that leaves ${name}`, () => {
    const api = apiRoutes({
      ...deleteRoutes,
      [EFFECT_PATH]: ok({
        ...effect,
        criticalPower: {
          before: { watts: 270, powerSource: "pod" },
          ...(after === undefined ? {} : { after }),
        },
      }),
    });
    layer(appTest(`/runs/${sampleRun.id}`, api.layer))("the summary", (it) => {
      it.effect("shows it in place of a difference", () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* play.click(button("Delete run"));
          yield* play.expect(HtmlLocator.role("table", { name: "Changes" })).toExist();
          expect(rowsOf(play, "Changes")).toContainEqual(["CP (W) Pod", change]);
        }),
      );
    });
  });
}

describe("a delete that fails", () => {
  const api = apiRoutes({ ...deleteRoutes, [`DELETE /runs/${sampleRun.id}`]: conflict });
  layer(appTest(`/runs/${sampleRun.id}`, api.layer))("the confirmation", (it) => {
    it.effect("tells why, stays open, and has no old failure when it opens again", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const alert = HtmlLocator.role("alert");
        yield* play.click(button("Delete run"));
        yield* play.click(inConfirm("Delete run"));
        yield* play.expect(Locator.inside(confirm, alert)).toHaveText("Changed elsewhere");
        yield* play.expect(inConfirm("Delete run")).toBeDisabled(false);
        yield* play.expect(inConfirm("Delete run")).toBeFocused();
        yield* play.click(inConfirm("Keep run"));
        yield* play.expect(alert).toBeAbsent();
        yield* play.click(button("Delete run"));
        yield* play.expect(confirm).toExist();
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });
});

describe("a delete that waits for its answer", () => {
  const api = apiRoutes({
    ...deleteRoutes,
    [`DELETE /runs/${sampleRun.id}`]: { ...ok({}), pending: true },
  });
  layer(appTest(`/runs/${sampleRun.id}`, api.layer))("the confirmation", (it) => {
    it.effect("cannot close, because the delete goes on", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Delete run"));
        yield* play.click(inConfirm("Delete run"));
        yield* play.expect(inConfirm("Deleting")).toBeDisabled();
        yield* play.expect(inConfirm("Keep run")).toBeDisabled();
        yield* play.fire(confirm, "cancel", { cancelable: true });
        yield* play.expect(confirm).toExist();
        // The page behind the modal takes no input.
        yield* play.expect(button("Edit run")).toBeAbsent();
      }),
    );
  });
});

describe("the Trash page", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "/settings": ok({ version: 1, settings: { ...sampleSettings, distanceUnit: "mi" } }),
    "/trash/runs": [ok({ version: 1, runs: [item] }), ok({ version: 1, runs: [] })],
    [RESTORE_PATH]: ok({ version: 1, run: sampleRun }),
  });
  layer(appTest("/runs/trash", api.layer), { buildPerTest: true })("/runs/trash", (it) => {
    it.effect("lists the deleted runs and restores one", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(HtmlLocator.role("heading", { name: "Trash", level: 1 })).toExist();
        expect(play.root.head().title).toBe("Leveret: Trash");
        yield* play.expect(HtmlLocator.role("table", { name: "Deleted runs" })).toExist();
        expect(rowsOf(play, "Deleted runs")).toStrictEqual([
          ["Tempo20 Dec 2026", "20 Dec 2026", "7.67", "1:02:05", "22 Dec 2026", "29", "Restore"],
        ]);
        yield* play.click(button("Restore Tempo, 20 Dec 2026"));
        yield* play.expect(Locator.text("Run restored.")).toExist();
        yield* play.expect(Locator.text("Trash is empty.")).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "Open run" })).toBeFocused();
      }),
    );
  });

  const taken = apiRoutes({
    ...prepareRoutes,
    "/trash/runs": ok({ version: 1, runs: [item], unreadableIds: ["run_broken"] }),
    [RESTORE_PATH]: conflict,
  });
  layer(appTest("/runs/trash", taken.layer), { buildPerTest: true })("with a refusal", (it) => {
    it.effect("names the run that it cannot restore and keeps its row", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(Locator.text("1 run cannot be read")).toExist();
        const restore = button("Restore Tempo, 20 Dec 2026");
        yield* play.click(restore);
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Tempo: This run was imported again after the delete.");
        yield* play.expect(restore).toBeDisabled(false);
        yield* play.expect(restore).toBeFocused();
      }),
    );
  });

  const again = apiRoutes({
    ...prepareRoutes,
    "/trash/runs": [
      ok({ version: 1, runs: [item] }),
      ok({ version: 1, runs: [{ ...item, changeSeq: 10 }] }),
      ok({ version: 1, runs: [] }),
    ],
    [RESTORE_PATH]: ok({ version: 1, run: sampleRun }),
  });
  layer(appTest("/runs/trash", again.layer), { buildPerTest: true })("with a new delete", (it) => {
    it.effect("restores a run that another device deleted again after the restore", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const restore = button("Restore Tempo, 20 Dec 2026");
        yield* play.click(restore);
        yield* play.expect(Locator.text("Run restored.")).toExist();
        yield* play.expect(restore).toBeDisabled(false);
        yield* play.click(restore);
        yield* play.expect(Locator.text("Trash is empty.")).toExist();
        expect(Arr.map(sent(again, "POST"), ({ query }) => query)).toStrictEqual([
          "baseChangeSeq=8",
          "baseChangeSeq=10",
        ]);
      }),
    );
  });

  const slow = apiRoutes({
    ...prepareRoutes,
    "/trash/runs": [ok({ version: 1, runs: [item] }), { ...ok({}), pending: true }],
    [RESTORE_PATH]: ok({ version: 1, run: sampleRun }),
  });
  layer(appTest("/runs/trash", slow.layer), { buildPerTest: true })("before a new list", (it) => {
    it.effect("cannot restore the same delete again", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const restore = button("Restore Tempo, 20 Dec 2026");
        yield* play.click(restore);
        yield* play.expect(Locator.text("Run restored.")).toExist();
        yield* play.expect(restore).toBeDisabled();
      }),
    );
  });

  const runs = apiRoutes({ ...prepareRoutes, "/trash/runs": ok({ version: 1, runs: [] }) });
  layer(appTest("/runs", runs.layer), { buildPerTest: true })("from the runs page", (it) => {
    it.effect("opens with the Trash link", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const link = HtmlLocator.role("link", { name: "Trash" });
        yield* play.expect(link).toExist();
        expect(play.root.get(link).attrs?.["href"]).toBe("/runs/trash");
      }),
    );
  });
});
