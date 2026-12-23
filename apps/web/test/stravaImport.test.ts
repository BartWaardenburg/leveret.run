import { InternalError } from "@leveret/contract/Errors";
import type { ImportStravaResponse, StravaActivityUpload } from "@leveret/contract/Runs";
import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { buildZip } from "../../../packages/ingest/test/stravaFixtures.ts";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { fileZipSource, importStravaArchive, stravaBatches } from "../src/app/stravaImport.ts";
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

      expect(totals).toEqual({ imported: 2, skipped: 2, failed: 1 });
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
      expect(totals).toEqual({ imported: 0, skipped: 2, failed: 3 });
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
