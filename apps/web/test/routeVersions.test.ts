/** The version of the saved route in the builder after a change in the library or on another device. */
import { describe, expect } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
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
  comeBack,
  EDIT,
  NEW,
  type Page,
  passWait,
  routeName,
  saveAs,
  theirs,
} from "./builderPage.ts";
import { A, B, C, drawnRoute } from "./routeFake.ts";

/** The route after another device gave it a name. The drawing is the same. */
const renamed = { ...drawnRoute, name: "Theirs", changeSeq: 9 };

const listArrives = Effect.andThen(TestClock.adjust("2 seconds"), TestHost.settle);

/** Opens the library, and drops the question about a change that is not saved. */
const leave = ({ play }: Page) =>
  Effect.gen(function* () {
    const pages = yield* Router.Router;
    yield* pages.navigate(AppRoute.Prepare.href());
    yield* TestHost.settle;
    if (play.root.all(button("Leave")).length > 0) {
      yield* play.click(button("Leave"));
      yield* TestHost.settle;
    }
  });

/** Gives the route the name "Canal" in the library, and goes back to the builder. */
const renameAndGoBack = ({ play }: Page, name: string) =>
  Effect.gen(function* () {
    const pages = yield* Router.Router;
    yield* play.click(button(`Rename ${name}`));
    yield* play.type(HtmlLocator.label("Name"), "Canal");
    yield* play.click(button("Save name"));
    yield* TestHost.settle;
    yield* pages.back;
    yield* TestHost.settle;
  });

describe("the builder after a rename in the library", () => {
  builderTest("has the new name of a saved route, and saves on top of it", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.type(routeName, "Canall");
      yield* saveAs(page, "Canall");
      yield* renameAndGoBack(page, "Canall");
      yield* play.expect(routeName).toHaveValue("Canal");
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* saveAs(page, "Canal");
      expect(server.routes[0]).toMatchObject({ name: "Canal", controlPoints: [A, B] });
    }),
  );

  builderTest("has the new name of a new route, and saves on top of it", NEW, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canall");
      yield* saveAs(page, "Canall");
      yield* renameAndGoBack(page, "Canall");
      yield* play.expect(routeName).toHaveValue("Canal");
      yield* clickMap(play, C);
      yield* passWait;
      yield* saveAs(page, "Canal");
      expect(server.routes[1]).toMatchObject({ name: "Canal", controlPoints: [A, B, C] });
    }),
  );

  builderTest("keeps a name that the runner did not save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play } = page;
      yield* play.type(routeName, "Mine");
      yield* leave(page);
      yield* renameAndGoBack(page, "Dike route");
      yield* play.expect(routeName).toHaveValue("Mine");
    }),
  );

  builderTest("has the new name with a drawing that the runner did not save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* leave(page);
      yield* renameAndGoBack(page, "Dike route");
      yield* play.expect(routeName).toHaveValue("Canal");
      yield* play.expect(button("Remove waypoint 3")).toBeAbsent();
      yield* saveAs(page, "Canal");
      expect(server.routes[0]).toMatchObject({ name: "Canal", controlPoints: [A, B] });
    }),
  );

  builderTest("saves a drawing from before the new name arrives", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.readDelay = 1000;
      yield* leave(page);
      yield* listArrives;
      yield* renameAndGoBack(page, "Dike route");
      yield* play.expect(routeName).toHaveValue("Dike route");
      yield* play.click(button("Remove waypoint 3"));
      yield* listArrives;
      yield* play.expect(routeName).toHaveValue("Canal");
      yield* saveAs(page, "Canal");
      expect(server.routes[0]).toMatchObject({ name: "Canal", controlPoints: [A, B] });
    }),
  );

  for (const typed of ["Dike route", "Canal"]) {
    builderTest(`saves a drawing under "${typed}" while no list arrives`, EDIT, (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        const pages = yield* Router.Router;
        yield* leave(page);
        server.routesFail = true;
        yield* renameAndGoBack(page, "Dike route");
        yield* play.expect(routeName).toHaveValue("Dike route");
        yield* play.type(routeName, typed);
        yield* play.click(button("Remove waypoint 3"));
        yield* passWait;
        server.routesFail = false;
        yield* saveAs(page, "Canal");
        expect(server.routes[0]).toMatchObject({ name: "Canal", controlPoints: [A, B] });
        yield* pages.back;
        yield* TestHost.settle;
        yield* play.expect(routeName).toHaveValue("Canal");
      }),
    );
  }

  builderTest("saves on top of a save without an answer", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.next = "stores in silence";
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("20 seconds");
      yield* leave(page);
      yield* renameAndGoBack(page, "Dike route");
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* saveAs(page, "Canal");
      expect(server.routes[0]).toMatchObject({ name: "Canal", controlPoints: [B, A] });
    }),
  );

  builderTest("still asks the router for the line of a route from an outage", NEW, (page) =>
    Effect.gen(function* () {
      const { play, router } = page;
      router.state = "down";
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.type(routeName, "Canall");
      yield* saveAs(page, "Canall");
      yield* renameAndGoBack(page, "Canall");
      yield* play.expect(routeName).toHaveValue("Canal");
      yield* play.expect(button("Snap to paths")).toHaveAttribute("aria-pressed", "true");
      yield* play.expect(button("Retry")).toExist();
    }),
  );
});

describe("the builder after a change on another device", () => {
  builderTest("shows the new version when the runner comes back to the page", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Theirs");
      yield* play.expect(button("Remove waypoint 3")).toBeAbsent();
      yield* play.type(routeName, "Mine");
      yield* saveAs(page, "Mine");
      expect(server.routes[0]).toMatchObject({ name: "Mine", controlPoints: [A, C] });
    }),
  );

  builderTest("keeps the change of the runner", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.routes = [theirs];
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Dike route");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes).toStrictEqual([theirs]);
    }),
  );

  builderTest(
    "keeps the name of the runner when the other device gave it another one",
    EDIT,
    (page) =>
      Effect.gen(function* () {
        const { play, server } = page;
        yield* play.type(routeName, "Mine");
        server.routes = [renamed];
        yield* comeBack;
        yield* play.expect(routeName).toHaveValue("Mine");
        yield* play.click(button("Save route"));
        yield* play.expect(alert).toHaveText("Changed elsewhere");
        expect(server.routes).toStrictEqual([renamed]);
      }),
  );

  builderTest("asks nothing when the runner leaves after a new name", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      server.routes = [renamed];
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Theirs");
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* TestHost.settle;
      yield* play.expect(button("Leave")).toBeAbsent();
    }),
  );

  builderTest("keeps the open export when only the name is new", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Export GPX"));
      server.routes = [renamed];
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Theirs");
      yield* play.expect(button("Download GPX")).toExist();
    }),
  );

  builderTest("keeps the message of a conflict", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      server.routes = [theirs];
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      yield* comeBack;
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      yield* play.click(button("Load saved route"));
      yield* play.expect(routeName).toHaveValue("Theirs");
    }),
  );
});

describe("a new list of the routes", () => {
  builderTest("keeps an undo after a save without an answer", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.next = "stores in silence";
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("20 seconds");
      yield* play.click(button("Undo"));
      yield* comeBack;
      yield* play.expect(button("Remove waypoint 3")).toExist();
      yield* saveAs(page, "Dike route");
      expect(server.routes[0]).toMatchObject({ controlPoints: [A, B, C], changeSeq: 9 });
    }),
  );

  builderTest("keeps an undo after a save without an answer that got a new name", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.next = "stores in silence";
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("20 seconds");
      yield* play.click(button("Undo"));
      server.routes = Arr.map(server.routes, (route) => ({
        ...route,
        name: "Theirs",
        changeSeq: 9,
      }));
      yield* comeBack;
      yield* play.expect(button("Remove waypoint 3")).toExist();
      yield* saveAs(page, "Theirs");
      expect(server.routes[0]).toMatchObject({ controlPoints: [A, B, C], changeSeq: 10 });
    }),
  );

  builderTest("changes nothing while a save is on its way", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* TestClock.adjust("55 seconds");
      server.writeDelay = 15_000;
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.type(routeName, "Dike route");
      server.routes = [theirs];
      yield* TestClock.adjust("10 seconds");
      yield* TestHost.setVisible(false);
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      yield* play.expect(routeName).toHaveValue("Dike route");
      yield* play.expect(button("Remove waypoint 3")).toExist();
    }),
  );

  builderTest("keeps the steps of Undo while the route has no newer version", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* saveAs(page, "Dike route");
      server.routes = [...server.routes, { ...theirs, id: "route_other", changeSeq: 12 }];
      yield* pages.back;
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Dike route");
      yield* play.click(button("Undo"));
      yield* play.expect(button("Remove waypoint 3")).toExist();
    }),
  );

  builderTest("does not bring the version from before a save back", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const pages = yield* Router.Router;
      yield* play.type(routeName, "Second");
      server.routesFail = true;
      yield* saveAs(page, "Second");
      yield* pages.back;
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Second");
    }),
  );
});

describe("a save that reaches the server after a save of its undo", () => {
  /** Saves an undone change late, and gives the version that the server then has. */
  const saveLate = ({ play, server }: Page) =>
    Effect.gen(function* () {
      const pages = yield* Router.Router;
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.next = "arrives late";
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("20 seconds");
      yield* play.click(button("Undo"));
      yield* play.click(button("Save route"));
      yield* TestHost.settle;
      yield* pages.back;
      yield* TestHost.settle;
      server.arrive();
      const [late = drawnRoute] = server.routes;
      expect(late).toMatchObject({ controlPoints: [A, B], changeSeq: 8 });
      return late;
    });

  builderTest("does not bring the undone change back", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      yield* saveLate(page);
      yield* comeBack;
      yield* play.expect(button("Remove waypoint 3")).toExist();
      yield* play.type(routeName, "Second");
      yield* saveAs(page, "Second");
      expect(server.routes[0]).toMatchObject({ name: "Second", controlPoints: [A, B, C] });
    }),
  );

  builderTest("shows its drawing when it got a new name", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const late = yield* saveLate(page);
      server.routes = [{ ...late, name: "Theirs", changeSeq: 9 }];
      yield* comeBack;
      yield* play.expect(button("Remove waypoint 3")).toBeAbsent();
      yield* play.type(routeName, "Second");
      yield* saveAs(page, "Second");
      expect(server.routes[0]).toMatchObject({ name: "Second", controlPoints: [A, B] });
    }),
  );

  builderTest("does not count any more after a new name", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, server } = page;
      const late = yield* saveLate(page);
      server.routes = [renamed];
      yield* comeBack;
      yield* play.expect(routeName).toHaveValue("Theirs");
      const changedBack = { ...late, changeSeq: 10 };
      server.routes = [changedBack];
      yield* play.type(routeName, "Second");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes).toStrictEqual([changedBack]);
    }),
  );
});
