import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import {
  ImportStravaRequest,
  type ImportStravaResponse,
  type StravaActivityUpload,
} from "@leveret/contract/Runs";
import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { ZipError } from "@leveret/ingest/Zip";
import { buildZip } from "../../../packages/ingest/test/stravaFixtures.ts";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { ApiUnavailable } from "../src/app/leveret.ts";
import {
  fileZipSource,
  importStravaArchive,
  settledCount,
  stravaBatches,
  UNREADABLE,
} from "../src/app/stravaImport.ts";
import { apiRoutes, bodiesOf, posted, signedInRoutes } from "./apiFake.ts";

const TEXT = new TextEncoder();

const CSV = Arr.join(
  [
    "Activity ID,Activity Date,Activity Name,Activity Type,Filename",
    '201,"Nov 2, 2026, 7:30:00 AM",Easy run,Run,activities/201.gpx',
    '202,"Nov 3, 2026, 6:00:00 PM",Commute,Ride,activities/202.fit.gz',
    '203,"Nov 4, 2026, 7:00:00 AM",Hills,Trail Run,activities/203.fit.gz',
    '204,"Nov 5, 2026, 7:00:00 AM",Manual,Run,',
    '205,"Nov 6, 2026, 7:00:00 AM",Lost,Run,activities/205.fit',
  ],
  "\n",
);

/** A Strava export with deflated text files, stored gzip files, and a media file. */
const exportArchive = buildZip([
  { path: "activities.csv", bytes: TEXT.encode(CSV), deflate: true },
  { path: "activities/201.gpx", bytes: TEXT.encode("<gpx>201</gpx>"), deflate: true },
  { path: "activities/202.fit.gz", bytes: new Uint8Array([1, 2, 3]), deflate: false },
  { path: "activities/203.fit.gz", bytes: new Uint8Array([4, 5, 6, 7]), deflate: false },
  { path: "media/photo.jpg", bytes: new Uint8Array(64), deflate: false },
]);

/** An archive in which the data of one deflated entry is overwritten. */
const damaged = (archive: Uint8Array, path: string): Uint8Array => {
  const bytes = new Uint8Array(archive);
  const text = Arr.join(
    Arr.map(Arr.fromIterable(bytes), (byte) => String.fromCharCode(byte)),
    "",
  );
  const start = Option.getOrThrow(Str.indexOf(path)(text)) + path.length;
  bytes.fill(0xff, start, start + 8);
  return bytes;
};

/** An export without `activities.csv` that holds `count` runs. */
const runsArchive = (count: number) =>
  buildZip(
    Arr.makeBy(count, (index) => ({
      path: `activities/${index}.gpx`,
      bytes: TEXT.encode(`<gpx>${index}</gpx>`),
      deflate: true,
    })),
  );

const reply = (
  activities: ReadonlyArray<StravaActivityUpload>,
  status: "imported" | "duplicate",
): ImportStravaResponse => ({
  version: 1,
  imported: status === "imported" ? activities.length : 0,
  skipped: status === "duplicate" ? activities.length : 0,
  failed: 0,
  results: Arr.map(activities, (activity) => ({
    path: activity.path,
    status,
    runId: "run_1",
    reason: null,
  })),
});

/** The error of an answer with a status that the contract does not hold. */
const refusedWith = (status: number) => {
  const request = HttpClientRequest.post("/imports/strava");
  return new HttpClientError.HttpClientError({
    reason: new HttpClientError.StatusCodeError({
      request,
      response: HttpClientResponse.fromWeb(request, new Response("", { status })),
    }),
  });
};

/** The report of an import, and the number of files in each request. `answer` gets the index of the request. */
const importedWith = <E>(
  bytes: Uint8Array,
  answer: (
    activities: ReadonlyArray<StravaActivityUpload>,
    request: number,
  ) => Effect.Effect<ImportStravaResponse, E>,
) =>
  Effect.gen(function* () {
    const sizes: Array<number> = [];
    const report = yield* importStravaArchive(
      fileZipSource(new Blob([new Uint8Array(bytes)])),
      (activities) => {
        sizes.push(activities.length);
        return answer(activities, sizes.length - 1);
      },
    );
    return { sizes, report };
  });

describe("the Strava export import in the browser", () => {
  it.effect("posts only the run files, with their metadata, and adds up the counts", () =>
    Effect.gen(function* () {
      const bytes = yield* exportArchive;
      const posted: Array<ReadonlyArray<StravaActivityUpload>> = [];

      const totals = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        (activities) =>
          Effect.sync(() => {
            posted.push(activities);
            return reply(activities, "imported");
          }),
      );

      expect(totals).toEqual({
        total: 5,
        imported: 2,
        skipped: 2,
        failures: [{ path: "activities/205.fit", reason: "The file is missing from the archive." }],
        stop: null,
      });
      expect(posted).toHaveLength(1);
      expect(posted[0]).toEqual([
        {
          path: "activities/201.gpx",
          activityId: "201",
          name: "Easy run",
          activityType: "Run",
          dataBase64: btoa("<gpx>201</gpx>"),
        },
        {
          path: "activities/203.fit.gz",
          activityId: "203",
          name: "Hills",
          activityType: "Trail Run",
          dataBase64: "BAUGBw==",
        },
      ]);
    }),
  );

  it.effect("counts a refused batch as failed and keeps the server counts of the others", () =>
    Effect.gen(function* () {
      const bytes = yield* exportArchive;
      const totals = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        () => Effect.fail(new InternalError({ message: "The API is down." })),
      );
      expect(totals.imported).toBe(0);
      expect(totals.skipped).toBe(2);
      expect(totals.failures).toHaveLength(3);
    }),
  );

  it.effect("imports the other files of an archive with one damaged entry", () =>
    Effect.gen(function* () {
      const bytes = damaged(yield* exportArchive, "activities/201.gpx");
      const report = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        (activities) => Effect.succeed(reply(activities, "imported")),
      );
      expect(report.imported).toBe(1);
      expect(report.failures).toEqual([
        { path: "activities/205.fit", reason: "The file is missing from the archive." },
        { path: "activities/201.gpx", reason: "Damaged or incomplete" },
      ]);
    }),
  );

  it.effect("sends the files of a refused batch one by one, so only the bad file fails", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(12);
      const sizes: Array<number> = [];
      const report = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        (activities) => {
          sizes.push(activities.length);
          return Arr.some(activities, ({ path }) => path === "activities/3.gpx")
            ? Effect.fail(new InternalError({ message: "Out of memory." }))
            : Effect.succeed(reply(activities, "imported"));
        },
      );
      expect(sizes).toEqual([10, ...Arr.makeBy(10, () => 1), 2]);
      expect(report).toEqual({
        total: 12,
        imported: 11,
        skipped: 0,
        failures: [{ path: "activities/3.gpx", reason: "Not accepted" }],
        stop: null,
      });
    }),
  );

  it.effect("stops with the reason after the end of the session or a rate limit", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(45);
      const cases = [
        { error: new Unauthorized({ message: "No session." }), stop: "Signed out" },
        { error: refusedWith(401), stop: "Signed out" },
        { error: refusedWith(429), stop: "Too many requests" },
      ];
      for (const { error, stop } of cases) {
        const { sizes, report } = yield* importedWith(bytes, (activities, request) =>
          request === 0 ? Effect.succeed(reply(activities, "imported")) : Effect.fail(error),
        );
        expect(sizes).toEqual([10, 10]);
        // The files of the refused request have no result: a later import can send them.
        expect(report).toEqual({ total: 45, imported: 10, skipped: 0, failures: [], stop });
      }
    }),
  );

  it.effect("sends the next batch after a request without an answer, and stops after three", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(45);
      const request = HttpClientRequest.post("/imports/strava");
      const cases = [
        refusedWith(502),
        refusedWith(503),
        refusedWith(504),
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        }),
        new ApiUnavailable(),
      ];
      for (const error of cases) {
        const { sizes, report } = yield* importedWith(bytes, () => Effect.fail(error));
        expect(sizes).toEqual([10, 10, 10]);
        expect(settledCount(report)).toBe(30);
        expect(Arr.dedupe(Arr.map(report.failures, ({ reason }) => reason))).toEqual(["No answer"]);
        expect(report.stop).toBe("No answer");
      }
    }),
  );

  it.effect("goes on when the server answers again before the third lost answer", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(45);
      const { sizes, report } = yield* importedWith(bytes, (activities, request) =>
        request === 2
          ? Effect.succeed(reply(activities, "imported"))
          : Effect.fail(refusedWith(503)),
      );
      expect(sizes).toEqual([10, 10, 10, 10, 5]);
      expect(report).toMatchObject({ imported: 10, stop: null });
      expect(report.failures).toHaveLength(35);
    }),
  );

  it.effect("counts the runs that a batch stored before its server error as imported", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(3);
      const { sizes, report } = yield* importedWith(bytes, (activities, request) =>
        request === 0
          ? Effect.fail(new InternalError({ message: "The answer was lost." }))
          : Effect.succeed(reply(activities, "duplicate")),
      );
      expect(sizes).toEqual([3, 1, 1, 1]);
      expect(report).toEqual({ total: 3, imported: 3, skipped: 0, failures: [], stop: null });
    }),
  );

  it.effect("ends between two files after a cancel while a refused batch goes file by file", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(23);
      const sizes: Array<number> = [];
      const places: Array<number> = [];
      const report = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        (activities) => {
          sizes.push(activities.length);
          return activities.length > 1
            ? Effect.fail(new InternalError({ message: "Out of memory." }))
            : Effect.succeed(reply(activities, "imported"));
        },
        {
          onProgress: (progress) => Effect.sync(() => places.push(settledCount(progress))),
          isCancelled: Effect.sync(() => sizes.length === 4),
        },
      );
      expect(sizes).toEqual([10, 1, 1, 1]);
      expect(places.at(-1)).toBe(3);
      expect(report).toEqual({ total: 23, imported: 3, skipped: 0, failures: [], stop: null });
    }),
  );

  it.effect("stops when the browser cannot read the ZIP any more", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(23);
      const file = fileZipSource(new Blob([new Uint8Array(bytes)]));
      const sizes: Array<number> = [];
      const report = yield* importStravaArchive(
        {
          size: file.size,
          read: (offset, length) =>
            sizes.length === 0
              ? file.read(offset, length)
              : Effect.fail(new ZipError({ message: UNREADABLE })),
        },
        (activities) => {
          sizes.push(activities.length);
          return Effect.succeed(reply(activities, "imported"));
        },
      );
      expect(sizes).toEqual([10]);
      expect(report).toEqual({
        total: 23,
        imported: 10,
        skipped: 0,
        failures: [],
        stop: UNREADABLE,
      });
    }),
  );

  it.effect("reports its place after each batch, and ends between two batches after a cancel", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(23);
      const places: Array<number> = [];
      const report = yield* importStravaArchive(
        fileZipSource(new Blob([new Uint8Array(bytes)])),
        (activities) => Effect.succeed(reply(activities, "imported")),
        {
          onProgress: (progress) => Effect.sync(() => places.push(settledCount(progress))),
          isCancelled: Effect.sync(() => places.length === 3),
        },
      );
      expect(places).toEqual([0, 10, 20]);
      expect(report).toEqual({ total: 23, imported: 20, skipped: 0, failures: [], stop: null });
    }),
  );

  it.effect("fails with a ZipError for a file that is not a ZIP archive", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        importStravaArchive(fileZipSource(new Blob(["not a zip"])), (activities) =>
          Effect.succeed(reply(activities, "duplicate")),
        ),
      );
      expect(error._tag).toBe("@leveret/ingest/ZipError");
      expect(error.message).toBe("This is not a ZIP file. Choose the ZIP of the export.");
    }),
  );

  it.effect("tells that a ZIP without activities is not a Strava export", () =>
    Effect.gen(function* () {
      const emptyZip = new Uint8Array(22);
      emptyZip.set([0x50, 0x4b, 0x05, 0x06]);
      const error = yield* Effect.flip(
        importStravaArchive(fileZipSource(new Blob([emptyZip])), (activities) =>
          Effect.succeed(reply(activities, "duplicate")),
        ),
      );
      expect(error.message).toBe("The ZIP has no activities. Choose the ZIP of a Strava export.");
    }),
  );

  it("splits uploads by file count and by size", () => {
    const small = Arr.makeBy(23, () => ({ entry: { uncompressedSize: 1000 } }));
    expect(Arr.map(stravaBatches(small), (batch) => batch.length)).toEqual([10, 10, 3]);

    const large = Arr.makeBy(5, () => ({ entry: { uncompressedSize: 10 * 1024 * 1024 } }));
    expect(Arr.map(stravaBatches(large), (batch) => batch.length)).toEqual([2, 2, 1]);
    expect(stravaBatches([])).toEqual([]);
  });
});

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api,
    TestFiles.layer,
    Layer.succeed(DeviceTimeZone, "Asia/Tokyo"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

const stravaApi = apiRoutes({
  ...signedInRoutes,
  "/imports/strava": {
    status: 200,
    body: {
      version: 1,
      imported: 1,
      skipped: 1,
      failed: 0,
      results: [
        { path: "activities/201.gpx", status: "imported", runId: "run_1", reason: null },
        { path: "activities/203.fit.gz", status: "duplicate", runId: "run_2", reason: null },
      ],
    },
  },
});

layer(appTest("/import", stravaApi.layer), { buildPerTest: true })("the import page", (it) => {
  it.effect("imports a Strava export and shows the counts in a table", () =>
    Effect.gen(function* () {
      const bytes = yield* exportArchive;
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.change(HtmlLocator.label("Strava export"), {
        files: [new File([new Uint8Array(bytes)], "export_42.zip")],
      });
      const table = HtmlLocator.role("table", { name: "Strava import of export_42.zip" });
      // The import reads the file through Blob streams, which resolve in real
      // time, outside the scheduler of the test host.
      for (let attempt = 0; attempt < 200 && play.root.all(table).length === 0; attempt += 1) {
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        yield* TestHost.settle;
      }
      yield* play.expect(table).toExist();
      const failures = HtmlLocator.role("table", { name: "Failed files" });
      expect(
        Arr.map(play.root.all(Locator.inside(failures, Locator.tag("tr"))), (row) =>
          Locator.textOf(row),
        ),
      ).toStrictEqual(["Failed fileReason", "205.fitThe file is missing from the archive."]);
      expect(
        Arr.map(play.root.all(Locator.inside(table, Locator.tag("tr"))), (row) =>
          Locator.textOf(row),
        ),
      ).toStrictEqual(["ResultActivities", "Imported1", "Skipped3", "Failed1"]);
      const [body] = yield* bodiesOf(posted(stravaApi));
      expect(body).toMatchObject({
        activities: Arr.makeBy(2, () => ({ timeZone: "Asia/Tokyo" })),
      });
    }),
  );
});

const decodeBatch = Schema.decodeUnknownOption(Schema.fromJsonString(ImportStravaRequest));

/** An API that stores each batch one second after it arrives. */
const slowApi = apiRoutes({
  ...signedInRoutes,
  "/imports/strava": ({ body }) => ({
    status: 200,
    delay: 1000,
    body: reply(Option.getOrThrow(decodeBatch(body)).activities, "imported"),
  }),
});

layer(appTest("/import", slowApi.layer), { buildPerTest: true })("a long Strava import", (it) => {
  it.effect("shows its place, asks before a leave, and shows the totals after a cancel", () =>
    Effect.gen(function* () {
      const bytes = yield* runsArchive(23);
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      const router = yield* Router.Router;
      const button = (name: string) => HtmlLocator.role("button", { name });
      const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
      /** Waits in real time, because the import reads the file through Blob streams. */
      const waitFor = (isDone: () => boolean) =>
        Effect.gen(function* () {
          for (let attempt = 0; attempt < 200 && !isDone(); attempt += 1) {
            yield* TestClock.withLive(Effect.sleep("10 millis"));
            yield* TestHost.settle;
          }
        });
      const shows = (text: string) => () => play.root.all(Locator.text(text)).length > 0;

      yield* play.change(HtmlLocator.label("Strava export"), {
        files: [new File([new Uint8Array(bytes)], "export_42.zip")],
      });
      yield* waitFor(() => posted(slowApi).length === 1);
      yield* play.expect(Locator.text("0 of 23")).toExist();
      yield* TestClock.adjust("1 second");
      yield* waitFor(shows("10 of 23"));
      yield* play.expect(Locator.text("10 of 23")).toExist();
      yield* waitFor(() => posted(slowApi).length === 2);

      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.click(Locator.inside(question, button("Stay")));
      yield* play.click(button("Cancel"));
      yield* TestClock.adjust("1 second");
      yield* waitFor(shows("Cancelled at 20 of 23"));

      yield* play.expect(Locator.text("Cancelled at 20 of 23")).toExist();
      const table = HtmlLocator.role("table", { name: "Strava import of export_42.zip" });
      expect(
        Arr.map(play.root.all(Locator.inside(table, Locator.tag("tr"))), (row) =>
          Locator.textOf(row),
        ),
      ).toStrictEqual(["ResultActivities", "Imported20", "Skipped0", "Failed0"]);
      expect(posted(slowApi)).toHaveLength(2);
      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.expect(question).toBeAbsent();
    }),
  );
});

/** Waits in real time, because the import reads the file through Blob streams. */
const waitFor = (isDone: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200 && !isDone(); attempt += 1) {
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      yield* TestHost.settle;
    }
  });

/** An API that stores `batches` batches and answers each later one with `status`. */
const refusingApi = (batches: number, status: number) => {
  let seen = 0;
  return apiRoutes({
    ...signedInRoutes,
    "/imports/strava": ({ body }) => {
      seen += 1;
      return seen <= batches
        ? { status: 200, body: reply(Option.getOrThrow(decodeBatch(body)).activities, "imported") }
        : { status, body: {} };
    },
  });
};

describe("a Strava import that the server refuses", () => {
  const cases = [
    { batches: 1, status: 429, count: 45, text: "Stopped at 10 of 45: Too many requests" },
    { batches: 1, status: 401, count: 45, text: "Stopped at 10 of 45: Signed out" },
    { batches: 0, status: 503, count: 45, text: "Stopped at 30 of 45: No answer" },
    { batches: 0, status: 503, count: 12, text: "Nothing imported from small.zip" },
  ];
  for (const { batches, status, count, text } of cases) {
    layer(appTest("/import", refusingApi(batches, status).layer), { buildPerTest: true })(
      `status ${status} for ${count} runs`,
      (it) => {
        it.effect("tells the reason and never says that it imported the file", () =>
          Effect.gen(function* () {
            const bytes = yield* runsArchive(count);
            const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
            yield* play.change(HtmlLocator.label("Strava export"), {
              files: [new File([new Uint8Array(bytes)], "small.zip")],
            });
            const table = HtmlLocator.role("table", { name: "Strava import of small.zip" });
            yield* waitFor(() => play.root.all(table).length > 0);
            yield* play.expect(Locator.text(text)).toExist();
            yield* play.expect(Locator.text("Imported small.zip")).toBeAbsent();
          }),
        );
      },
    );
  }
});
