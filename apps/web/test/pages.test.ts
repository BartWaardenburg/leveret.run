import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MAX_AUTH_BODY_BYTES } from "@leveret/contract/BodyLimit";
import type { RunStepResult } from "@leveret/contract/Runs";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpEffect from "effect/http/HttpEffect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { accountExportHref, exportArchiveHref, runExportHref } from "../src/app/leveret.ts";
import { CLIENT_SCRIPT, RenderBudget } from "../src/app/pages.ts";
import { handleWebRequest } from "../src/app/webRoutes.ts";
import {
  type ApiFake,
  apiRoutes,
  pending,
  prepareRoutes,
  sampleArchives,
  samplePlan,
  sampleRun,
  sampleSettings,
  session,
  signedInRoutes,
  signedOutRoutes,
  unauthorized,
  urlsOf,
  watchClaimed,
  watchCodeRateLimited,
  workoutRoutes,
  workoutDetail,
  workoutRun,
} from "./apiFake.ts";
import { webHandler } from "./support/render.ts";

/** The session cookie of the browser in these tests. */
const COOKIE = "leveret_session=token-1";

/** Sends one request through the handler of the web Worker. */
const send = (path: string, api: Layer.Layer<HttpClient.HttpClient>, init: RequestInit = {}) =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api);
    const handler = webHandler(client);
    const response = yield* Effect.promise(() =>
      handler(new Request(`http://localhost${path}`, init)),
    );
    return {
      status: response.status,
      headers: response.headers,
      contentType: response.headers.get("content-type"),
      disposition: response.headers.get("content-disposition"),
      setCookie: response.headers.getSetCookie(),
      body: yield* Effect.promise(() => response.text()),
    };
  });

/** The answer of an API that is down. */
const serverDown = { status: 500, body: { message: "Down." } };

const signedIn = (): ApiFake => apiRoutes(signedInRoutes);

/** Every page path of the application, with a word that its server render shows. */
const PAGES: ReadonlyArray<readonly [string, string]> = [
  ["/", "tempo.fit"],
  ["/runs", "tempo.fit"],
  ["/runs/trash", "Days left"],
  ["/prepare", "River loop"],
  ["/plan", "Race power plan"],
  ["/settings", "Power zones"],
  ["/signin", "Go to runs"],
  ["/import", "FIT files"],
  ["/fitness", "Critical power"],
  ["/watch", "Pairing code"],
  [`/runs/${sampleRun.id}`, "Avg power"],
];

/** No device of the runner is a Watch. */
const noWatch = {
  "/account/sessions": { status: 200, body: { version: 1, sessions: [] } },
};

/** An API that cannot be reached: every request fails in transport. */
const unreachableApi = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request }),
      }),
    ),
  ),
);

/** The pages with a stored plan. */
const planRoutes = {
  ...prepareRoutes,
  "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
  "/trash/runs": {
    status: 200,
    body: {
      version: 1,
      runs: [
        {
          id: "run_deleted",
          filename: "dike.fit",
          startedAt: 1_792_049_400_000,
          localDate: "2026-10-15",
          timeZone: "UTC",
          distanceM: 8000,
          durationSec: 2400,
          changeSeq: 8,
          deletedAt: 1_797_000_000_000,
          purgeAfter: 1_799_592_000_000,
          daysLeft: 25,
        },
      ],
    },
  },
};

/** The comparison of the workout run with an equal earlier session that has these steps. */
const equalTo = (steps: ReadonlyArray<RunStepResult>) => ({
  [`/runs/${workoutRun.id}/comparison`]: {
    status: 200,
    body: {
      version: 1,
      runId: workoutRun.id,
      sessions: [
        {
          runId: "run_reps_1",
          plannedStepIndexes: [1],
          steps: Arr.filter(steps, ({ kind }) => kind === "work"),
        },
      ],
      usual: [],
    },
  },
});

describe("the server render", () => {
  it.effect.each(PAGES)("renders %s in Reed Rhythm with no NaN", ([path, text]) =>
    Effect.gen(function* () {
      const page = yield* send(path, apiRoutes(planRoutes).layer, {
        headers: { cookie: COOKIE },
      });
      expect(page.status).toBe(200);
      expect(page.contentType).toContain("text/html");
      expect(page.body).toContain(text);
      expect(page.body).toContain(`--color-sand: ${palette.sand};`);
      expect(page.body).toContain(`--color-paper: ${palette.paper};`);
      expect(page.body).toContain(`--color-ink: ${palette.ink};`);
      expect(page.body).toContain("Source Serif 4");
      expect(page.body).toContain("Figtree");
      expect(page.body).toContain("font-variant-numeric: var(--font-numeric)");
      expect(page.body).not.toContain("NaN");
      expect(page.body).not.toContain("Infinity");
      // The onboarding has the Paper top bar instead of the rail.
      if (path === "/signin") {
        expect(page.body).toContain('class="rr-onb-bar"');
        expect(page.body).not.toMatch(/<nav [^>]*aria-label="Main"/u);
      } else {
        expect(page.body).toMatch(/<nav [^>]*aria-label="Main"/u);
      }
    }),
  );

  it.effect("links the favicon from design/logo-final/favicon.svg with all three tracks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.readFileString(
        fileURLToPath(new URL("../../../design/logo-final/favicon.svg", import.meta.url)),
      );
      const expected = Str.replace(/\n\s*/gu, "")(Str.replace(/<title>[^<]*<\/title>/u, "")(file));
      const page = yield* send("/", signedIn().layer, { headers: { cookie: COOKIE } });
      const href =
        /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,([^"]+)">/u.exec(
          page.body,
        )?.[1];
      const favicon = decodeURIComponent(href ?? "");
      expect(favicon).toBe(expected);
      expect(Str.split("<path ")(favicon)).toHaveLength(4);
      expect(favicon).toContain("@media(prefers-color-scheme:dark)");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("renders no time to the race before the browser reads the clock", () =>
    Effect.gen(function* () {
      const page = yield* send("/plan", apiRoutes(planRoutes).layer, {
        headers: { cookie: COOKIE },
      });
      expect(page.body).toContain("Adapt plan");
      expect(page.body).not.toMatch(/days? to go/u);
      expect(page.body).not.toContain("2001");
    }),
  );

  it.effect("forwards the cookie of the browser to every API call of the render", () =>
    Effect.gen(function* () {
      const api = signedIn();
      yield* send("/", api.layer, { headers: { cookie: COOKIE, "x-other": "kept back" } });
      expect(Arr.sort(urlsOf(api.requests), Order.String)).toStrictEqual([
        "http://api.test/auth/session",
        "http://api.test/fitness",
        "http://api.test/runs",
        "http://api.test/settings",
        "http://api.test/shoes",
      ]);
      for (const request of api.requests) {
        expect(request.headers["cookie"]).toBe(COOKIE);
        expect(request.headers["x-other"]).toBeUndefined();
      }
    }),
  );

  it.effect("renders the runs of the signed-in user with links and signatures", () =>
    Effect.gen(function* () {
      const page = yield* send("/", signedIn().layer, { headers: { cookie: COOKIE } });
      expect(page.body).toMatch(/<title[^>]*>Leveret: Runs<\/title>/u);
      expect(page.body).toContain(`href="/runs/${sampleRun.id}"`);
      expect(page.body).toContain("Thu 15 Oct");
      expect(page.body).toContain('datetime="2026-10-15T07:30:00.000Z">07:30</time>');
      expect(page.body).toContain("Week 42");
      expect(page.body).toContain("12 to 18 Oct");
      // The fitness report gives the day of the run a load of 95.3: 3 of 4 pips.
      expect(page.body).toContain('aria-label="Effort 3 of 4"');
      expect(page.body).toContain('data-tone="pr"');
      expect(page.body).toContain("12.35");
      expect(page.body).toContain("1:02:05");
      expect(page.body).toMatch(
        /aria-label="Signature: pace \d+:\d{2} to \d+:\d{2} per km, heart rate \d+ to \d+ bpm"/u,
      );
      expect(page.body).toContain("Sign out");
    }),
  );

  it.effect("renders the sign-in link when the browser has no session", () =>
    Effect.gen(function* () {
      const page = yield* send("/", apiRoutes(signedOutRoutes).layer);
      expect(page.status).toBe(200);
      expect(page.body).toContain('data-state="signed-out"');
      expect(page.body).toContain('href="/signin"');
      expect(page.body).not.toContain("tempo.fit");
    }),
  );

  const SESSION_READS: ReadonlyArray<readonly [string, string]> = [
    ["/runs", "/runs"],
    ["/plan", "/plan"],
    ["/settings", "/settings"],
    [`/runs/${sampleRun.id}`, `/runs/${sampleRun.id}`],
  ];

  it.effect.each(SESSION_READS)(
    "offers the sign-in in the page when the session ends during the render of %s",
    ([path, read]) =>
      Effect.gen(function* () {
        const api = apiRoutes({ ...prepareRoutes, [read]: unauthorized });
        const page = yield* send(path, api.layer, { headers: { cookie: COOKIE } });
        expect(page.status).toBe(200);
        expect(page.body).toContain("Sign in with passkey");
        expect(page.body).toContain('data-state="signed-out"');
        expect(page.body).not.toContain('href="/signin"');
        expect(page.body).not.toContain("Sign out");
      }),
  );

  it.effect("offers a retry and no sign-in when the session check answers 500", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ ...prepareRoutes, "/auth/session": serverDown });
      const page = yield* send("/runs", api.layer, { headers: { cookie: COOKIE } });
      expect(page.status).toBe(200);
      expect(page.body).toContain("Leveret does not answer.");
      expect(page.body).toContain("Try again");
      expect(page.body).not.toContain('data-state="signed-out"');
      expect(page.body).not.toContain("Sign in with passkey");
      expect(page.setCookie).toStrictEqual([]);
    }),
  );

  it.effect("renders the loading state when a read misses the render budget", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ ...signedInRoutes, "/runs": pending });
      const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api.layer);
      const handler = webHandler(client, "50 millis");
      const response = yield* Effect.promise(() =>
        handler(new Request("http://localhost/runs", { headers: { cookie: COOKIE } })),
      );
      const body = yield* Effect.promise(() => response.text());
      expect(response.status).toBe(200);
      expect(body).toContain('aria-busy="true"');
      expect(body).toContain("Loading");
      expect(body).not.toContain("tempo.fit");
    }),
  );

  it.effect.each(SESSION_READS)(
    "keeps the session when a read answers 500 during the render of %s",
    ([path, read]) =>
      Effect.gen(function* () {
        const api = apiRoutes({ ...prepareRoutes, [read]: serverDown });
        const page = yield* send(path, api.layer, { headers: { cookie: COOKIE } });
        expect(page.status).toBe(200);
        expect(page.body).toContain("Sign out");
        expect(page.body).not.toContain('data-state="signed-out"');
        expect(page.body).not.toContain("Sign in with passkey");
      }),
  );

  it.effect("sends a write that answers 401 to the API one time", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ ...prepareRoutes, "PUT /plan": unauthorized });
      const answer = yield* send("/api/plan", api.layer, {
        method: "PUT",
        headers: { cookie: COOKIE, "content-type": "application/json" },
        body: "{}",
      });
      expect(answer.status).toBe(401);
      expect(Arr.filter(api.requests, ({ method }) => method === "PUT")).toHaveLength(1);
    }),
  );

  it.effect("renders the chart lanes of a run review", () =>
    Effect.gen(function* () {
      const page = yield* send(`/runs/${sampleRun.id}`, signedIn().layer, {
        headers: { cookie: COOKIE },
      });
      expect(page.body).toContain('data-lane="power"');
      expect(page.body).toContain('data-lane="heartRate"');
      expect(page.body).toContain('data-lane="pace"');
      expect(page.body).toContain("PACE /KM");
    }),
  );

  it.effect("renders the workout strip, the step lines and the steps of a workout run", () =>
    Effect.gen(function* () {
      // The newest earlier run of the family has the same reps, so the readouts compare them.
      const routes = { ...workoutRoutes, ...equalTo(workoutDetail.stepResults ?? []) };
      const page = yield* send(`/runs/${workoutRun.id}`, apiRoutes(routes).layer, {
        headers: { cookie: COOKIE },
      });
      expect(page.status).toBe(200);
      expect(page.body).toContain('aria-label="Workout strip: 3 steps, 10:00"');
      // The strip starts at the left edge of the plot area: the first step starts at 0 s.
      expect(page.body).toContain('data-strip-offset="60"');
      // The strip spans the plot area of the 1296 px chart: 1296 - 60 - 8 = 1228 px.
      expect(page.body).toContain('viewBox="0 0 1228 20"');
      expect(page.body).toContain('data-boundary="200"');
      expect(page.body).toContain('data-boundary="400"');
      expect(page.body).toContain('aria-label="Steps"');
      expect(page.body).toContain('href="/runs/run_reps_1"');
      expect(page.body).not.toContain('href="/runs/run_easy_1"');
      expect(page.body).not.toContain("NaN");
    }),
  );

  it.effect(
    "names two runs of one day by their time and keeps the change equal to the shown watts",
    () =>
      Effect.gen(function* () {
        const withPower = (watts: number) =>
          Arr.map(workoutDetail.stepResults ?? [], (step) => ({
            ...step,
            averagePowerW: watts,
            plannedDistanceM: step.kind === "work" ? step.actualDistanceM : null,
          }));
        const routes = {
          ...workoutRoutes,
          [`/runs/${workoutRun.id}`]: {
            status: 200,
            body: { ...workoutDetail, stepResults: withPower(297.5) },
          },
          "/runs": {
            status: 200,
            body: {
              version: 1,
              runs: [
                workoutRun,
                {
                  ...workoutRun,
                  id: "run_reps_1",
                  startedAt: workoutRun.startedAt - 3_600_000,
                },
              ],
            },
          },
          ...equalTo(withPower(297)),
        };
        const page = yield* send(`/runs/${workoutRun.id}`, apiRoutes(routes).layer, {
          headers: { cookie: COOKIE },
        });
        const table =
          /<table[^>]*aria-label="Rep power in W".*?<\/table>/su.exec(page.body)?.[0] ?? "";
        const cells = Arr.map(
          Arr.fromIterable(Str.matchAll(/<t[hd][^>]*>([^<]*)</gu)(table)),
          (match) => match[1],
        );
        expect(cells).toEqual(expect.arrayContaining(["298", "297", "+1"]));
        expect(table).toMatch(/data-run="now"[^>]*>\d+ \w+ 07:30</u);
        expect(table).toMatch(/data-run="before"[^>]*>\d+ \w+ 06:30</u);
      }),
  );

  it.effect("links the client bundle and embeds the hydration state", () =>
    Effect.gen(function* () {
      const page = yield* send("/", signedIn().layer, { headers: { cookie: COOKIE } });
      expect(page.body).toContain(`<script type="module" src="${CLIENT_SCRIPT}"></script>`);
      const state = Str.split('<script type="application/json" id="state">')(page.body)[1] ?? "";
      expect(state).toMatch(/^\{.*"~query".*"tempo\.fit".*\}<\/script>/su);
      expect(state).toContain('"/App"');
    }),
  );

  it.effect("answers an unknown path with 404 inside the shell", () =>
    Effect.gen(function* () {
      const page = yield* send("/nowhere", signedIn().layer);
      expect(page.status).toBe(404);
      expect(page.body).toContain("Page not found.");
      expect(page.body).toMatch(/<nav [^>]*aria-label="Main"/u);
      expect(page.body).toMatch(/<title[^>]*>Not found<\/title>/u);
      expect(page.body).not.toContain("NaN");
    }),
  );

  it.effect("renders the API alert when the API cannot be reached", () =>
    Effect.gen(function* () {
      const page = yield* send("/fitness", unreachableApi);
      expect(page.status).toBe(200);
      expect(page.body).toContain("Leveret does not answer.");
    }),
  );
});

describe("the headers of a page", () => {
  it.effect.each([
    ["a page", "/runs"],
    ["a page that does not exist", "/nothing"],
    ["the sign-in", "/signin"],
    ["a redirect", "/runs/"],
  ] as const)("closes %s for frames, foreign scripts and caches", ([, path]) =>
    Effect.gen(function* () {
      const { headers } = yield* send(path, signedIn().layer, { headers: { cookie: COOKIE } });
      const policy = Str.split("; ")(headers.get("content-security-policy") ?? "");
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("script-src 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("base-uri 'none'");
      expect(headers.get("x-frame-options")).toBe("DENY");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("same-origin");
      expect(headers.get("cache-control")).toBe("private, no-store");
    }),
  );

  it.effect("renders no script and no event handler that the policy stops", () =>
    Effect.gen(function* () {
      for (const [path] of PAGES) {
        const { body } = yield* send(path, signedIn().layer, { headers: { cookie: COOKIE } });
        const scripts = Arr.map([...Str.matchAll(/<script[^>]*>/gu)(body)], ([tag]) => tag);
        expect(scripts).toEqual([
          '<script type="application/json" id="state">',
          `<script type="module" src="${CLIENT_SCRIPT}">`,
        ]);
        expect(body).not.toMatch(/<[^>]+\son[a-z]+\s*=/u);
      }
    }),
  );

  it.effect.each([
    ["two slashes", "//other.example/", "/other.example"],
    ["two slashes and a page", "//other.example/runs/", "/other.example/runs"],
    ["a backslash", "/\\other.example/", "/other.example"],
    ["a dot segment", "/..//other.example/", "/other.example"],
    ["one slash", "/runs/", "/runs"],
  ] as const)("keeps a redirect from a path with %s on this origin", ([, path, location]) =>
    Effect.gen(function* () {
      const { headers, status } = yield* send(path, signedIn().layer);
      expect(status).toBe(301);
      expect(headers.get("location")).toBe(location);
    }),
  );
});

describe("the API proxy", () => {
  it.effect("gives the API the address of the browser, so each address has its own limits", () =>
    Effect.gen(function* () {
      const api = signedIn();
      yield* send("/api/runs", api.layer, {
        headers: { cookie: COOKIE, "cf-connecting-ip": "203.0.113.9" },
      });
      expect(api.requests[0]?.headers["cf-connecting-ip"]).toBe("203.0.113.9");
    }),
  );

  it.effect("forwards a GET under /api with its query and the forwarded headers only", () =>
    Effect.gen(function* () {
      const api = signedIn();
      const response = yield* send("/api/runs?probe=1", api.layer, {
        headers: {
          cookie: COOKIE,
          authorization: "Bearer token-2",
          accept: "application/json",
          "if-none-match": '"tile-1"',
          "x-forwarded-for": "203.0.113.9",
        },
      });
      expect(response.status).toBe(200);
      expect(response.contentType).toContain("application/json");
      expect(response.body).toContain('"filename":"tempo.fit"');
      expect(api.requests).toHaveLength(1);
      const [request] = api.requests;
      expect(request?.method).toBe("GET");
      expect(request?.url).toBe("http://api.test/runs?probe=1");
      expect(request?.headers["cookie"]).toBe(COOKIE);
      expect(request?.headers["authorization"]).toBe("Bearer token-2");
      expect(request?.headers["accept"]).toBe("application/json");
      expect(request?.headers["if-none-match"]).toBe('"tile-1"');
      expect(request?.headers["x-forwarded-for"]).toBeUndefined();
    }),
  );

  it.effect("refuses a body above the limit of its path and does not call the API", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/passkey/register/options": { status: 200, body: {} } });
      const register = (length: number) =>
        send("/api/auth/passkey/register/options", api.layer, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: Str.repeat(length)("a"),
        });
      expect((yield* register(MAX_AUTH_BODY_BYTES + 1)).status).toBe(413);
      expect(api.requests).toHaveLength(0);
      expect((yield* register(MAX_AUTH_BODY_BYTES)).status).toBe(200);
    }),
  );

  it.effect("keeps the auth body limit on normalized and malformed proxy paths", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/passkey/register/options": { status: 200, body: {} } });
      const oversized = Str.repeat(MAX_AUTH_BODY_BYTES + 1)("a");
      for (const path of [
        "/api/AUTH/passkey/register/options",
        "/api//auth/passkey/register/options",
        "/api/auth//passkey/register/options",
        "/api/auth%2fpasskey/register/options",
        "/api/auth;/passkey/register/options",
      ]) {
        const response = yield* send(path, api.layer, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: oversized,
        });
        expect(response.status, path).toBe(413);
      }
      // Malformed percent-encoding is rejected before reaching the API.
      const malformed = yield* send("/api/auth%ZZ/passkey/register/options", api.layer, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: oversized,
      });
      expect([404, 413]).toContain(malformed.status);
      expect(api.requests).toHaveLength(0);
    }),
  );

  it.effect("passes the file name of an original recording back to the browser", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/runs/run-1/export": {
          status: 200,
          body: "FIT",
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="tempo.fit"',
          },
        },
      });
      const response = yield* send("/api/runs/run-1/export", api.layer, {
        headers: { cookie: COOKIE },
      });
      expect(response.status).toBe(200);
      expect(response.contentType).toBe("application/octet-stream");
      expect(response.disposition).toBe('attachment; filename="tempo.fit"');
      expect(urlsOf(api.requests)).toStrictEqual(["http://api.test/runs/run-1/export"]);
    }),
  );

  it.effect("forwards a POST with its body and content type, and passes set-cookie back", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/imports/fit": {
          status: 200,
          body: { version: 1, runId: "run_1", deduplicated: false, changeSeq: 1 },
          headers: { "set-cookie": "probe=1; Path=/; HttpOnly" },
        },
      });
      const payload = '{"filename":"a.fit","fitBase64":"AAEC"}';
      const response = yield* send("/api/imports/fit", api.layer, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: COOKIE },
        body: payload,
      });
      expect(response.status).toBe(200);
      expect(response.setCookie).toStrictEqual(["probe=1; Path=/; HttpOnly"]);
      const [request] = api.requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe("http://api.test/imports/fit");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers["cookie"]).toBe(COOKIE);
      expect(request?.body).toBe(payload);
    }),
  );

  it.effect.each<readonly [string, string, Readonly<Record<string, string>>]>([
    ["a page", "/runs", {}],
    ["a read of a page", "/api/runs", { "x-leveret-user": "user-1" }],
    ["the public map manifest", "/api/map/manifest", { "x-leveret-user": "user-1" }],
  ])("sends no session cookie from its own session check with %s", ([, path, headers]) =>
    Effect.gen(function* () {
      const setCookie = `${COOKIE}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax`;
      const api = apiRoutes({
        ...signedInRoutes,
        "/auth/session": { ...session, headers: { "set-cookie": setCookie } },
      });
      const response = yield* send(path, api.layer, { headers: { ...headers, cookie: COOKIE } });
      expect(response.status).toBe(200);
      expect(response.setCookie).toStrictEqual([]);
    }),
  );

  it.effect("offers the sign-in at once for a cookie whose session ended", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/session": unauthorized });
      const page = yield* send("/runs", api.layer, { headers: { cookie: COOKIE } });
      expect(page.status).toBe(200);
      expect(page.body).toContain("Sign in");
      expect(page.body).not.toContain("tempo.fit");
      expect(urlsOf(api.requests)).toStrictEqual(["http://api.test/auth/session"]);
    }),
  );

  it.effect.each([
    "/auth/passkey/register/verify",
    "/auth/passkey/login/verify",
    "/AUTH/passkey/register/verify",
    "//auth/passkey/login/verify",
    "/auth/passkey/login/verify/",
    "/auth/passkey/register/verify;v=1",
  ])("keeps the session token of %s from the browser and passes the cookie", (path) =>
    Effect.gen(function* () {
      const api = apiRoutes({
        [path]: {
          status: 200,
          body: { userId: "user-1", deviceId: "device-1", sessionToken: "secret", expiresAt: 1 },
          headers: { "set-cookie": "leveret_session=secret; Path=/; HttpOnly; SameSite=Lax" },
        },
      });
      const response = yield* send(`/api${path}`, api.layer, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost" },
        body: '{"challengeId":"c1","response":{"id":"x"}}',
      });
      expect(response.status).toBe(200);
      expect(response.contentType).toContain("application/json");
      expect(response.setCookie).toStrictEqual([
        "leveret_session=secret; Path=/; HttpOnly; SameSite=Lax",
      ]);
      expect(response.body).not.toContain("sessionToken");
      expect(response.body).not.toContain("secret");
      expect(response.body).toBe('{"userId":"user-1","deviceId":"device-1","expiresAt":1}');
    }),
  );

  it.effect("passes a failed session check through unchanged", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/passkey/login/verify": unauthorized });
      const response = yield* send("/api/auth/passkey/login/verify", api.layer, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(401);
      expect(response.body).toContain("@leveret/contract/Unauthorized");
    }),
  );

  it.effect.each([
    ["a claimed code", watchClaimed, '"deviceLabel":"Apple Watch"'],
    ["a rate limit", watchCodeRateLimited, "@leveret/contract/TooManyRequestsError"],
  ] as const)("forwards a watch code claim and passes back %s", ([, answer, text]) =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/watch/claim": answer });
      const payload = '{"code":"ABC234"}';
      const response = yield* send("/api/auth/watch/claim", api.layer, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
          cookie: COOKIE,
        },
        body: payload,
      });
      expect(response.status).toBe(answer.status);
      expect(response.body).toContain(text);
      const [request] = api.requests;
      expect(request?.url).toBe("http://api.test/auth/watch/claim");
      expect(request?.headers["cookie"]).toBe(COOKIE);
      expect(request?.body).toBe(payload);
    }),
  );

  it.effect("forwards a POST from a page on the same origin", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/logout": { status: 200, body: { ok: true } } });
      const response = yield* send("/api/auth/logout", api.layer, {
        method: "POST",
        headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", cookie: COOKIE },
      });
      expect(response.status).toBe(200);
      expect(urlsOf(api.requests)).toStrictEqual(["http://api.test/auth/logout"]);
    }),
  );

  it.effect.each<readonly [string, Readonly<Record<string, string>>]>([
    ["another origin", { origin: "https://attacker.example" }],
    ["another port", { origin: "http://localhost:8080" }],
    ["an opaque origin", { origin: "null" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
  ])("refuses a POST from %s with 403 and does not call the API", ([, headers]) =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/logout": { status: 200, body: { ok: true } } });
      const response = yield* send("/api/auth/logout", api.layer, {
        method: "POST",
        headers: { ...headers, cookie: COOKIE },
      });
      expect(response.status).toBe(403);
      expect(api.requests).toStrictEqual([]);
    }),
  );

  it.effect.each<readonly [string, Readonly<Record<string, string>>]>([
    ["a page on the same origin", { origin: "http://localhost", "sec-fetch-site": "same-origin" }],
    ["a client that is not a browser", { authorization: "Bearer watch-token" }],
  ])("forwards a recording PUT from %s with its body", ([, headers]) =>
    Effect.gen(function* () {
      const sha256 = Str.repeat(64)("a");
      const receipt = { version: 1, runId: "run-1", sha256, deduplicated: false };
      const api = apiRoutes({ "/runs/run-1/recording": { status: 200, body: receipt } });
      const payload = `{"sha256":"${sha256}","recordingBase64":"TFZSUg=="}`;
      const response = yield* send("/api/runs/run-1/recording", api.layer, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json", cookie: COOKIE },
        body: payload,
      });
      expect(response.status).toBe(200);
      expect(response.body).toBe(
        `{"version":1,"runId":"run-1","sha256":"${sha256}","deduplicated":false}`,
      );
      const [request] = api.requests;
      expect(request?.method).toBe("PUT");
      expect(request?.url).toBe("http://api.test/runs/run-1/recording");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.body).toBe(payload);
    }),
  );

  it.effect.each<readonly [string, Readonly<Record<string, string>>]>([
    ["another origin", { origin: "https://attacker.example" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
  ])("refuses a recording PUT from %s with 403 and does not call the API", ([, headers]) =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/runs/run-1/recording": { status: 200, body: {} } });
      const response = yield* send("/api/runs/run-1/recording", api.layer, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json", cookie: COOKIE },
        body: "{}",
      });
      expect(response.status).toBe(403);
      expect(api.requests).toStrictEqual([]);
    }),
  );

  it.effect.each<readonly [string, string, typeof session, number, ReadonlyArray<string>]>([
    ["the user of the session", "user-1", session, 200, ["GET /auth/session", "PUT /plan"]],
    ["another user", "user-2", session, 401, ["GET /auth/session"]],
    ["a user without a session", "user-1", unauthorized, 401, ["GET /auth/session"]],
    ["a user while the API is down", "user-1", serverDown, 502, ["GET /auth/session"]],
  ])("checks a write from the page of %s", ([, pageUser, sessionAnswer, status, calls]) =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/auth/session": sessionAnswer,
        "PUT /plan": { status: 200, body: { version: 1, plan: null } },
      });
      const response = yield* send("/api/plan", api.layer, {
        method: "PUT",
        headers: { "x-leveret-user": pageUser, "content-type": "application/json", cookie: COOKIE },
        body: "{}",
      });
      expect(response.status).toBe(status);
      expect(
        Arr.map(api.requests, ({ method, url }) => `${method} ${new URL(url).pathname}`),
      ).toStrictEqual(calls);
      expect(api.requests[0]?.headers["cookie"]).toBe(COOKIE);
    }),
  );

  it.effect("refuses a read from the page of another user", () =>
    Effect.gen(function* () {
      const api = apiRoutes(signedInRoutes);
      const headers = { "x-leveret-user": "user-2", cookie: COOKIE };
      const response = yield* send("/api/runs", api.layer, { headers });
      expect(response.status).toBe(401);
      expect(urlsOf(api.requests)).toStrictEqual(["http://api.test/auth/session"]);
    }),
  );

  it.effect.each<readonly [string, string, typeof session, number]>([
    ["the user of the session", "user-1", session, 200],
    ["another user", "user-2", session, 401],
    ["a user without a session", "user-1", unauthorized, 401],
    ["a user while the API is down", "user-1", serverDown, 502],
  ])("checks each download link on the page of %s", ([, pageUser, sessionAnswer, status]) =>
    Effect.gen(function* () {
      const [archive] = sampleArchives.archives;
      const links = [
        [accountExportHref(pageUser), "/account/export", ""],
        ...(archive === undefined
          ? []
          : [
              [exportArchiveHref(archive, pageUser), "/account/export/files", "archive=0"] as const,
            ]),
        [runExportHref("run-1", pageUser), "/runs/run-1/export", ""],
      ] as const;
      expect(links).toHaveLength(3);
      for (const [href, path, query] of links) {
        const api = apiRoutes({
          "/auth/session": sessionAnswer,
          [path]: { status: 200, body: "data of user-1" },
        });
        const response = yield* send(href, api.layer, { headers: { cookie: COOKIE } });
        expect(response.status, href).toBe(status);
        expect(Str.includes("data of user-1")(response.body), href).toBe(status === 200);
        const [check, download] = api.requests;
        expect(check?.url).toBe("http://api.test/auth/session");
        expect(check?.headers["cookie"]).toBe(COOKIE);
        // The API does not get the user of the page.
        const url = download === undefined ? null : new URL(download.url);
        const got =
          url === null
            ? null
            : [url.pathname, `${Str.slice(1)(url.search)}${download?.query ?? ""}`];
        expect(got, href).toStrictEqual(status === 200 ? [path, query] : null);
      }
    }),
  );

  it.effect("refuses a request that names two users", () =>
    Effect.gen(function* () {
      const api = apiRoutes(signedInRoutes);
      for (const url of [
        "/api/runs?page-user=user-1&page-user=user-2",
        "/api/runs?page-user=user-1",
      ]) {
        const headers = { "x-leveret-user": "user-2", cookie: COOKIE };
        expect((yield* send(url, api.layer, { headers })).status, url).toBe(401);
      }
      const url = "/api/runs?page-user=user-1&page-user=user-2";
      expect((yield* send(url, api.layer, { headers: { cookie: COOKIE } })).status).toBe(401);
    }),
  );

  it.effect("forwards a PATCH from a page on the same origin with its body", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "PATCH /runs/run-1": { status: 200, body: { version: 1, run: sampleRun } },
      });
      const payload = '{"title":"Hill reps","effort":4}';
      const response = yield* send("/api/runs/run-1", api.layer, {
        method: "PATCH",
        headers: {
          origin: "http://localhost",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: COOKIE,
        },
        body: payload,
      });
      expect(response.status).toBe(200);
      const [request] = api.requests;
      expect(request?.method).toBe("PATCH");
      expect(request?.url).toBe("http://api.test/runs/run-1");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers["cookie"]).toBe(COOKIE);
      expect(request?.body).toBe(payload);
    }),
  );

  it.effect("forwards a DELETE from a page on the same origin without a body", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "DELETE /routes/route-1": {
          status: 200,
          body: { version: 1, deletedRouteId: "route-1", changeSeq: 4 },
        },
      });
      const response = yield* send("/api/routes/route-1", api.layer, {
        method: "DELETE",
        headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", cookie: COOKIE },
      });
      expect(response.status).toBe(200);
      expect(response.body).toContain("route-1");
      const [request] = api.requests;
      expect(request?.method).toBe("DELETE");
      expect(request?.url).toBe("http://api.test/routes/route-1");
      expect(request?.headers["content-type"]).toBeUndefined();
      expect(request?.body).toBe("");
    }),
  );

  it.effect.each(["PATCH", "DELETE"])(
    "refuses a %s from another origin with 403 and does not call the API",
    (method) =>
      Effect.gen(function* () {
        const api = apiRoutes({ "/runs/run-1": { status: 200, body: {} } });
        const response = yield* send("/api/runs/run-1", api.layer, {
          method,
          headers: { origin: "https://attacker.example", cookie: COOKIE },
        });
        expect(response.status).toBe(403);
        expect(api.requests).toStrictEqual([]);
      }),
  );

  it.effect("forwards a POST without a body", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/auth/passkey/login/options": {
          status: 200,
          body: { challengeId: "c2", options: { challenge: "abc" } },
        },
      });
      const response = yield* send("/api/auth/passkey/login/options", api.layer, {
        method: "POST",
      });
      expect(response.status).toBe(200);
      expect(api.requests[0]?.method).toBe("POST");
      expect(api.requests[0]?.body).toBe("");
    }),
  );

  it.effect("forwards a read with duplicate leading slashes without slicing the path", () =>
    Effect.gen(function* () {
      const api = signedIn();
      const response = yield* send("//api/health?probe=1", api.layer);
      expect(response.status).toBe(200);
      expect(urlsOf(api.requests)).toStrictEqual(["http://api.test/health?probe=1"]);
    }),
  );

  it.effect("passes the status of the API through", () =>
    Effect.gen(function* () {
      const response = yield* send("/api/runs", apiRoutes(signedOutRoutes).layer);
      expect(response.status).toBe(401);
    }),
  );

  it.effect("passes a 500 of the session check through", () =>
    Effect.gen(function* () {
      const api = apiRoutes({ "/auth/session": serverDown });
      const response = yield* send("/api/auth/session", api.layer, { headers: { cookie: COOKIE } });
      expect(response.status).toBe(500);
    }),
  );

  it.effect("answers 502 when the API cannot be reached", () =>
    Effect.gen(function* () {
      const read = yield* send("/api/health", unreachableApi);
      expect(read.status).toBe(502);
      const write = yield* send("/api/imports/fit", unreachableApi, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(write.status).toBe(502);
    }),
  );

  it.effect("logs why the API cannot be reached, without the credentials", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      const collect = Logger.map(Logger.formatJson, (line) => {
        lines.push(line);
      });
      const client = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new TypeError("Network lost."),
            }),
          }),
        ),
      ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("http://api.invalid")));
      const handler = HttpEffect.toWebHandler(
        Effect.provideService(handleWebRequest(client), RenderBudget, "30 seconds").pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set([collect])),
        ),
      );
      const answer = yield* Effect.promise(() =>
        handler(new Request("http://localhost/api/runs", { headers: { cookie: COOKIE } })),
      );
      expect(yield* Effect.promise(() => answer.text())).toBe("Leveret does not answer.");
      const [line = ""] = lines;
      expect(line).toContain("TransportError: Network lost.");
      expect(line).toContain('"method":"GET"');
      expect(line).not.toContain(COOKIE);
    }),
  );
});

describe("the server render of a new runner", () => {
  const start = {
    ...signedInRoutes,
    "/runs": { status: 200, body: { version: 1, runs: [] } },
    "/fitness": {
      status: 200,
      body: { version: 1, latestCpWatts: null, series: [], cpHistory: [] },
    },
    "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
  };
  const withRuns = { ...start, "/runs": signedInRoutes["/runs"] ?? start["/runs"] };

  for (const [name, path, routes, text] of [
    ["the empty runs page", "/", start, "0 of 3"],
    ["the runs page without a CP", "/", withRuns, "1 of 3"],
    ["the fitness page", "/fitness", start, "Schedule CP test"],
  ] as const) {
    it.effect(`has the data of ${name}`, () =>
      Effect.gen(function* () {
        const page = yield* send(path, apiRoutes({ ...routes, ...noWatch }).layer, {
          headers: { cookie: COOKIE },
        });
        expect(page.body).toContain(text);
        expect(page.body).not.toContain('aria-busy="true"');
        expect(Str.split(page.body, '<div id="app">')[1]).not.toContain("rr-skeleton");
      }),
    );
  }
});
