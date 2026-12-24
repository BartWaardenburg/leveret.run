/** The saves of the route builder: after a lost answer, an outage of the router, or a change of another device. */
import { describe, expect } from "@effect/vitest";
import type { SavedRoute } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { AppRoute } from "../src/app/routes.ts";
import {
  alert,
  builderTest,
  button,
  clickMap,
  EDIT,
  NEW,
  type Page,
  passWait,
  routeName,
  status,
} from "./builderPage.ts";
import { A, B, C, drawnRoute, routedAnswer } from "./routeFake.ts";

const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });

/** The route as another device left it, with another line. */
const theirs: SavedRoute = {
  ...drawnRoute,
  name: "Theirs",
  controlPoints: [A, C],
  polyline: routedAnswer([A, C]).polyline,
  watchPolyline: routedAnswer([A, C]).watchPolyline,
  changeSeq: 9,
};

/** A save whose answer does not arrive. The server stores it, gets it later, or never gets it. */
const saveWithoutAnswer = (
  { play, server }: Page,
  next: "never arrives" | "stores in silence" | "arrives late",
) =>
  Effect.gen(function* () {
    server.next = next;
    yield* play.click(button("Save route"));
    yield* TestClock.adjust("20 seconds");
    yield* TestHost.settle;
    yield* play.expect(alert).toHaveText("Leveret does not answer.");
  });

const saveAs = ({ play }: Page, name: string) =>
  Effect.gen(function* () {
    yield* play.click(button("Save route"));
    yield* play.expect(status).toHaveText(`Route saved: ${name}`);
  });

/** Lets time pass until the page shows an alert. */
const untilAlert = (page: Page) =>
  Effect.gen(function* () {
    for (let second = 0; second < 30 && page.play.root.all(alert).length === 0; second += 1) {
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
    }
    yield* page.play.expect(alert).toExist();
  });

/** The runner comes back to the page after a while, so it reads its lists again. */
const comeBack = Effect.gen(function* () {
  yield* TestClock.adjust("2 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
  yield* TestHost.settle;
});

describe("a save after one whose answer was lost", () => {
  for (const next of ["stores in silence", "never arrives"] as const) {
    builderTest(`stores a later change when the first save "${next}"`, EDIT, (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        yield* play.type(routeName, "First");
        yield* saveWithoutAnswer(page, next);
        yield* play.type(routeName, "Second");
        yield* saveAs(page, "Second");
        expect(server.routes[0]).toMatchObject({
          name: "Second",
          changeSeq: next === "never arrives" ? 8 : 9,
        });
      }),
    );
  }

  builderTest("goes on from an earlier one of two saves", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.type(routeName, "First");
      yield* saveWithoutAnswer(page, "stores in silence");
      yield* play.type(routeName, "Second");
      yield* saveWithoutAnswer(page, "never arrives");
      yield* play.type(routeName, "Third");
      yield* saveAs(page, "Third");
      expect(server.routes[0]).toMatchObject({ name: "Third", changeSeq: 9 });
    }),
  );

  builderTest("stores the drawing that an undo shows again", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* saveWithoutAnswer(page, "stores in silence");
      expect(server.routes[0]?.controlPoints).toStrictEqual([A, B]);
      yield* play.click(button("Undo"));
      yield* saveAs(page, "Dike route");
      expect(server.routes[0]).toStrictEqual({ ...drawnRoute, changeSeq: 9 });
    }),
  );

  builderTest("comes with a question when the runner leaves before it", EDIT, (page) =>
    Effect.gen(function* () {
      const { play } = page;
      const pages = yield* Router.Router;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* saveWithoutAnswer(page, "stores in silence");
      yield* play.click(button("Undo"));
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* play.expect(question).toExist();
    }),
  );

  builderTest("goes on from a save that ended with Back", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.type(routeName, "First");
      server.next = "stores in silence";
      yield* play.click(button("Save route"));
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* play.click(button("Leave"));
      yield* pages.back;
      yield* TestHost.settle;
      yield* play.expect(alert).toHaveText("No answer");
      yield* play.type(routeName, "Second");
      yield* saveAs(page, "Second");
      expect(server.routes[0]).toMatchObject({ name: "Second", changeSeq: 9 });
    }),
  );

  builderTest("goes on from a save that arrives after a save of the undo", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* saveWithoutAnswer(page, "arrives late");
      yield* play.click(button("Undo"));
      yield* saveAs(page, "Dike route");
      yield* pages.back;
      yield* TestHost.settle;
      server.arrive();
      expect(server.routes[0]).toMatchObject({ controlPoints: [A, B], changeSeq: 8 });
      yield* play.type(routeName, "Second");
      yield* saveAs(page, "Second");
      expect(server.routes[0]).toMatchObject({ name: "Second", controlPoints: [A, B, C] });
    }),
  );

  builderTest("goes on from a save on top of it that arrives after a repeat of it", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.type(routeName, "First");
      yield* saveWithoutAnswer(page, "stores in silence");
      server.readDelay = 1000;
      yield* play.type(routeName, "Second");
      yield* play.click(button("Save route"));
      yield* TestHost.settle;
      server.next = "arrives late";
      yield* untilAlert(page);
      yield* play.expect(alert).toHaveText("Leveret does not answer.");
      yield* play.type(routeName, "First");
      yield* saveAs(page, "First");
      yield* pages.back;
      yield* TestHost.settle;
      server.arrive();
      expect(server.routes[0]).toMatchObject({ name: "Second", changeSeq: 9 });
      yield* play.type(routeName, "Third");
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      yield* play.expect(status).toHaveText("Route saved: Third");
      expect(server.routes[0]).toMatchObject({ name: "Third", changeSeq: 10 });
    }),
  );

  builderTest("comes with a question when the runner clears the new route", NEW, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canal");
      yield* saveWithoutAnswer(page, "stores in silence");
      expect(server.routes).toHaveLength(2);
      yield* play.click(button("Clear"));
      yield* play.type(routeName, "");
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* play.expect(question).toExist();
    }),
  );

  for (const [version, other] of [
    ["another name and drawing", theirs],
    ["the same name", { ...theirs, name: "First" }],
    ["the same drawing", { ...drawnRoute, name: "Theirs", changeSeq: 9 }],
  ] as const) {
    builderTest(`keeps a later version of another device with ${version}`, EDIT, (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        yield* play.type(routeName, "First");
        yield* saveWithoutAnswer(page, "stores in silence");
        server.routes = [other];
        yield* play.type(routeName, "Second");
        yield* play.click(button("Save route"));
        yield* play.expect(alert).toHaveText("Changed elsewhere");
        expect(server.routes).toStrictEqual([other]);
      }),
    );
  }
});

describe("a save whose answer comes after an undo", () => {
  builderTest("leaves the page before the line of the undo arrives", NEW, (page) =>
    Effect.gen(function* () {
      const { play, router, server } = page;
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canal");
      server.writeDelay = 1000;
      yield* play.click(button("Save route"));
      yield* clickMap(play, C);
      yield* passWait;
      router.delays = [2000];
      yield* play.click(button("Undo"));
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      yield* play.expect(status).toHaveText("Route saved: Canal");
      yield* play.expect(question).toBeAbsent();
    }),
  );
});

describe("a save after an outage of the router", () => {
  /** Saves straight legs, comes back to the route, and asks the router again. */
  const saveInOutage = ({ play, router }: Page) =>
    Effect.gen(function* () {
      router.state = "down";
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canal");
      yield* play.click(button("Save route"));
      yield* play.expect(status).toHaveText("Route saved: Canal");
      const pages = yield* Router.Router;
      yield* pages.back;
      yield* TestHost.settle;
      router.state = "works";
      yield* play.click(button("Retry"));
      yield* passWait;
      yield* play.expect(button("Retry")).toBeAbsent();
    });

  builderTest("stores the new line of the same points", NEW, (page) =>
    Effect.gen(function* () {
      yield* saveInOutage(page);
      yield* saveAs(page, "Canal");
      const { polyline } = routedAnswer([A, B]);
      expect(page.server.routes[1]).toMatchObject({ controlPoints: [A, B], polyline });
    }),
  );

  builderTest("comes with a question when the runner leaves before it", NEW, (page) =>
    Effect.gen(function* () {
      yield* saveInOutage(page);
      const pages = yield* Router.Router;
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* page.play.expect(question).toExist();
    }),
  );
});

describe("a save of only the name", () => {
  /** A drawing with surfaces and without a preference, as another client can store it. */
  const stored: SavedRoute = {
    ...Struct.omit(drawnRoute, ["preference"]),
    surfaceBreakdown: [{ label: "Gravel", pct: 100 }],
    waytypeBreakdown: [{ label: "Path", pct: 100 }],
  };

  builderTest(
    "changes nothing else",
    EDIT,
    (page) =>
      Effect.gen(function* () {
        yield* page.play.type(routeName, "Dike route north");
        yield* saveAs(page, "Dike route north");
        expect(page.server.routes).toStrictEqual([
          { ...stored, name: "Dike route north", changeSeq: 8 },
        ]);
      }),
    [stored],
  );
});

describe("a save of a route that another device changed", () => {
  builderTest(
    "without a change of the runner tells that the drawing is another one",
    EDIT,
    (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        server.routes = [{ ...theirs, name: drawnRoute.name }];
        yield* play.click(button("Save route"));
        yield* play.expect(alert).toHaveText("Changed elsewhere");
      }),
  );

  builderTest("keeps the name that the other device gave it", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [{ ...drawnRoute, name: "Theirs", changeSeq: 8 }];
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes[0]).toMatchObject({ name: "Theirs", changeSeq: 8 });
    }),
  );

  builderTest("keeps the change back to an earlier save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.type(routeName, "First");
      yield* saveWithoutAnswer(page, "stores in silence");
      yield* play.type(routeName, "Second");
      yield* saveAs(page, "Second");
      yield* pages.back;
      yield* TestHost.settle;
      const changedBack = { ...drawnRoute, name: "First", changeSeq: 10 };
      server.routes = [changedBack];
      yield* play.type(routeName, "Third");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes).toStrictEqual([changedBack]);
    }),
  );

  builderTest("keeps the change back to a save from before a conflict", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.type(routeName, "First");
      yield* saveWithoutAnswer(page, "stores in silence");
      server.routes = [theirs];
      yield* play.type(routeName, "Second");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      const changedBack = { ...drawnRoute, name: "First", changeSeq: 10 };
      server.routes = [changedBack];
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes).toStrictEqual([changedBack]);
    }),
  );

  builderTest("keeps a version that arrives during the save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.type(routeName, "First");
      yield* saveWithoutAnswer(page, "stores in silence");
      server.readDelay = 2000;
      yield* play.type(routeName, "Second");
      yield* play.click(button("Save route"));
      yield* TestHost.settle;
      server.routes = [theirs];
      yield* untilAlert(page);
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes).toStrictEqual([theirs]);
      yield* play.click(button("Load saved route"));
      yield* play.expect(routeName).toHaveValue("Theirs");
    }),
  );

  builderTest("tells that the route is gone when a delete arrives during the save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      server.writeDelay = 1000;
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* TestHost.settle;
      server.routes = [];
      yield* untilAlert(page);
      yield* play.expect(alert).toHaveText("Deleted elsewhere");
      yield* play.expect(routeName).toHaveValue("Mine");
    }),
  );

  for (const list of ["is on its way", "failed"] as const) {
    builderTest(`loads the changed version of a new route while the list ${list}`, NEW, (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        const pages = yield* Router.Router;
        yield* clickMap(play, A);
        yield* clickMap(play, B);
        yield* passWait;
        yield* play.type(routeName, "Canal");
        server.readDelay = 60_000;
        yield* saveAs(page, "Canal");
        yield* pages.back;
        yield* TestHost.settle;
        server.readDelay = 2000;
        server.routes = Arr.map(server.routes, (route) =>
          route.name === "Canal" ? { ...route, name: "Theirs", changeSeq: 9 } : route,
        );
        yield* play.type(routeName, "Mine");
        yield* play.click(button("Save route"));
        yield* TestHost.settle;
        server.routesFail = list === "failed";
        yield* untilAlert(page);
        yield* play.expect(alert).toHaveText("Changed elsewhere");
        if (list === "failed") {
          yield* TestClock.adjust("2 seconds");
          yield* TestHost.settle;
        }
        yield* play.click(button("Load saved route"));
        yield* play.expect(routeName).toHaveValue("Theirs");
      }),
    );
  }

  builderTest("loads the changed route before the page reads its list again", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      server.readDelay = 2000;
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* untilAlert(page);
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      yield* play.click(button("Load saved route"));
      yield* play.expect(routeName).toHaveValue("Theirs");
      yield* play.expect(button("Remove waypoint 3")).toBeAbsent();
      yield* TestClock.adjust("3 seconds");
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(status).toHaveText("Route saved: Mine");
      expect(server.routes[0]).toMatchObject({ name: "Mine", controlPoints: [A, C] });
    }),
  );

  builderTest("loads a version that came after the conflict", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      server.readDelay = 2000;
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* untilAlert(page);
      server.routes = [{ ...theirs, name: "Theirs again", changeSeq: 10 }];
      yield* comeBack;
      yield* TestClock.adjust("2 seconds");
      yield* TestHost.settle;
      yield* play.click(button("Load saved route"));
      yield* play.expect(routeName).toHaveValue("Theirs again");
    }),
  );

  builderTest("tells that the route is gone when the list has it no more", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      server.routes = [];
      yield* comeBack;
      yield* play.click(button("Load saved route"));
      yield* play.expect(alert).toHaveText("Deleted elsewhere");
      yield* play.expect(routeName).toHaveValue("Mine");
    }),
  );

  builderTest("does not tell a conflict that the page cannot check", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      server.routesFail = true;
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Leveret does not answer.");
      server.routesFail = false;
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      yield* play.click(button("Load saved route"));
      yield* play.expect(routeName).toHaveValue("Theirs");
    }),
  );
});

describe("a save of a route that another device deleted", () => {
  builderTest(
    "makes a new route at the second click after a create without an answer",
    NEW,
    (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        yield* clickMap(play, A);
        yield* clickMap(play, B);
        yield* passWait;
        yield* play.type(routeName, "Canal");
        yield* saveWithoutAnswer(page, "stores in silence");
        server.routes = [drawnRoute];
        yield* play.click(button("Save route"));
        yield* play.expect(alert).toExist();
        expect(server.routes).toStrictEqual([drawnRoute]);
        yield* saveAs(page, "Canal");
        expect(server.routes).toHaveLength(2);
      }),
  );

  builderTest("makes a new route at the first click", NEW, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canal");
      yield* saveAs(page, "Canal");
      const first = server.routes[1]?.id;
      server.routes = [drawnRoute];
      yield* pages.back;
      yield* TestHost.settle;
      yield* play.type(routeName, "Canal two");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Deleted elsewhere");
      yield* play.type(routeName, "Canal");
      yield* play.click(button("Save as new route"));
      yield* play.expect(status).toHaveText("Route saved: Canal");
      expect(server.routes).toHaveLength(2);
      expect(server.routes[1]?.id).not.toBe(first);
    }),
  );
});
