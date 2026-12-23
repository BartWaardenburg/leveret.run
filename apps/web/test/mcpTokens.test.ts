import { describe, expect, layer } from "@effect/vitest";
import type { McpToken, McpTokensDocument } from "@leveret/contract/Mcp";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, bodiesOf, prepareRoutes, sent, urlsOf } from "./apiFake.ts";

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api,
    TestFiles.layer,
  ).pipe(Layer.provideMerge(TestHost.layer()));

const PLAINTEXT = "lvr_mcp_0123456789abcdef0123456789abcdef";

const desk: McpToken = {
  id: "mcp_desk",
  label: "Desk",
  prefix: "lvr_mcp_0123",
  scopes: ["read_runs", "write_plan"],
  createdAt: Date.UTC(2026, 11, 20, 9),
  lastUsedAt: null,
  revokedAt: null,
};

const empty: McpTokensDocument = { version: 1, tokens: [], audit: [] };
const withDesk: McpTokensDocument = {
  version: 1,
  tokens: [desk],
  audit: [
    {
      id: "audit_2",
      tokenId: desk.id,
      tokenLabel: "Desk",
      tool: "update_plan",
      outcome: "denied",
      createdAt: Date.UTC(2026, 11, 21, 7, 5),
    },
    {
      id: "audit_1",
      tokenId: desk.id,
      tokenLabel: "Desk",
      tool: "list_runs",
      outcome: "ok",
      createdAt: Date.UTC(2026, 11, 21, 7, 4),
    },
  ],
};
const revoked: McpTokensDocument = {
  ...withDesk,
  tokens: [{ ...desk, revokedAt: Date.UTC(2026, 11, 22) }],
};

const mcpApi = apiRoutes({
  ...prepareRoutes,
  "GET /account/mcp-tokens": [
    { status: 200, body: empty },
    { status: 200, body: withDesk },
    { status: 200, body: revoked },
  ],
  "POST /account/mcp-tokens": {
    status: 200,
    body: { version: 1, token: desk, plaintext: PLAINTEXT },
  },
  "DELETE /account/mcp-tokens/mcp_desk": {
    status: 200,
    body: { version: 1, token: revoked.tokens[0] },
  },
});

const leaveApi = apiRoutes({
  ...prepareRoutes,
  "GET /account/mcp-tokens": { status: 200, body: withDesk },
  "POST /account/mcp-tokens": {
    status: 200,
    body: { version: 1, token: desk, plaintext: PLAINTEXT },
  },
});

describe("the MCP server card", () => {
  layer(appTest("/settings", leaveApi.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("does not show a new token again after Back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* play.click(HtmlLocator.role("button", { name: "Create token" }));
        yield* play.expect(Locator.text(PLAINTEXT)).toExist();

        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.expect(Locator.text(PLAINTEXT)).toBeAbsent();
        yield* router.back;

        yield* play.expect(Locator.text("lvr_mcp_0123********")).toExist();
        yield* play.expect(Locator.text(PLAINTEXT)).toBeAbsent();
      }),
    );
  });

  layer(appTest("/settings", mcpApi.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("creates a token with chosen scopes, shows it once, and revokes it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.expect(Locator.text("No calls yet")).toExist();
        yield* play
          .expect(HtmlLocator.role("switch", { name: "Write plan", checked: false }))
          .toExist();
        yield* play.expect(Locator.text("Write to Watch")).toBeAbsent();
        yield* play
          .expect(HtmlLocator.role("switch", { name: "Read runs", checked: true }))
          .toExist();

        yield* play.click(HtmlLocator.role("button", { name: "Create token" }));
        yield* play
          .expect(Locator.text("Enter a name for the token."))
          .toHaveAttribute("role", "alert");
        expect(sent(mcpApi, "POST")).toHaveLength(0);

        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* play.click(HtmlLocator.role("switch", { name: "Read plan" }));
        yield* play.click(HtmlLocator.role("switch", { name: "Write plan" }));
        yield* play.click(HtmlLocator.role("button", { name: "Create token" }));

        yield* play.expect(Locator.text(PLAINTEXT)).toExist();
        expect(yield* bodiesOf(sent(mcpApi, "POST"))).toStrictEqual([
          { id: expect.any(String), label: "Desk", scopes: ["read_runs", "write_plan"] },
        ]);
        yield* play.expect(Locator.text("lvr_mcp_0123********")).toExist();
        expect(
          Arr.map(
            play.root.all(Locator.inside(Locator.className("rr-table"), Locator.tag("tr"))),
            (row) => Locator.textOf(row),
          ),
        ).toStrictEqual([
          "DateTimeCallTokenResult",
          "21 Dec 202607:05update_planDeskRefused",
          "21 Dec 202607:04list_runsDeskDone",
        ]);

        yield* play.click(HtmlLocator.role("button", { name: "Done" }));
        yield* play.expect(Locator.text(PLAINTEXT)).toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "Revoke Desk" }));
        yield* play.expect(HtmlLocator.role("button", { name: "Revoke Desk" })).toBeAbsent();
        expect(urlsOf(sent(mcpApi, "DELETE"))).toStrictEqual([
          "http://api.test/account/mcp-tokens/mcp_desk",
        ]);
      }),
    );
  });
});
