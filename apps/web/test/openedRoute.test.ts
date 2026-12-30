/** A route that the runner drew and saved, and that opens in the builder again. */
import { describe, expect } from "@effect/vitest";
import { SnapRouteRequest } from "@leveret/contract/Routing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Router } from "effect/ui";
import { TestHost } from "effect/ui/testing";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, sent } from "./apiFake.ts";
import { builderTest, button, clickMap, NEW, passWait, routeName, status } from "./builderPage.ts";
import { A, B, C } from "./routeFake.ts";

/** The waypoints of each request to the router, in order. */
const requestedWaypoints = (api: ApiFake) =>
  Effect.forEach(
    Arr.filter(sent(api, "POST"), ({ url }) => Str.endsWith("/routes/snap")(url)),
    ({ body }) => Schema.decodeEffect(Schema.fromJsonString(SnapRouteRequest))(body),
  ).pipe(Effect.map(Arr.map(({ waypoints }) => waypoints)));

describe("a closed route that opens again", () => {
  const ways = [
    { name: "with Out & back", outAndBack: true, waypoints: [A, B, C, A, C, B, A] },
    { name: "without Out & back", outAndBack: false, waypoints: [A, B, C, A] },
  ];
  for (const { name, outAndBack, waypoints } of ways) {
    builderTest(`${name} keeps its way at the first change`, NEW, ({ api, play, server }) =>
      Effect.gen(function* () {
        const pages = yield* Router.Router;
        yield* Effect.forEach([A, B, C, { lat: 52.369, lon: 4.868 }], (point) =>
          clickMap(play, point),
        );
        yield* play.mounted(LeveretMapMount, { type: "waypointMoved", id: "w4", ...A });
        if (outAndBack) {
          yield* play.click(button("Out and back"));
        }
        yield* passWait;
        yield* play.type(routeName, "Canal");
        yield* play.click(button("Save route"));
        yield* play.expect(status).toHaveText("Route saved: Canal");

        const routeId = server.routes[1]?.id ?? "";
        yield* pages.navigate(AppRoute.RouteEditor.href({ params: { routeId } }));
        yield* TestHost.settle;
        yield* play
          .expect(button("Out and back"))
          .toHaveAttribute("aria-pressed", String(outAndBack));
        yield* play.click(button("Trail"));
        yield* passWait;
        expect(yield* requestedWaypoints(api)).toStrictEqual([waypoints, waypoints]);
      }),
    );
  }
});
