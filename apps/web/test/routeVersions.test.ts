/** The version of the saved route in the builder after a change in the library or on another device. */
import { describe, expect } from "@effect/vitest";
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
import { A, B, C } from "./routeFake.ts";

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

  builderTest("keeps a change that the runner did not save", EDIT, (page) =>
    Effect.gen(function* () {
      const { play } = page;
      const pages = yield* Router.Router;
      yield* play.type(routeName, "Mine");
      yield* pages.navigate(AppRoute.Prepare.href());
      yield* play.click(button("Leave"));
      yield* TestHost.settle;
      yield* renameAndGoBack(page, "Dike route");
      yield* play.expect(routeName).toHaveValue("Mine");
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
