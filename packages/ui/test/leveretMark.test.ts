import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import {
  leveretMark,
  MARK_CUTS,
  type MarkCut,
  type MarkTrack,
  markCutFor,
} from "../src/components/LeveretMark.ts";

/** The folder of the logo files, three folders above this test. */
const LOGO_FOLDER = fileURLToPath(new URL("../../../design/logo-final/", import.meta.url));

/** The logo file that each cut copies. */
const CUT_FILES: ReadonlyArray<readonly [MarkCut, string]> = [
  ["full", "leveret-mark.svg"],
  ["small", "leveret-mark-small.svg"],
  ["micro", "leveret-mark-16.svg"],
];

const PATH_PATTERN = /<path d="([^"]+)" fill="([^"]+)"\/>/g;

/** The viewBox grid and the filled paths of a logo file. */
const readLogo = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(`${LOGO_FOLDER}${name}`);
    const grid = Number(/viewBox="0 0 (\d+) \d+"/.exec(text)?.[1]);
    const tracks: ReadonlyArray<MarkTrack> = Arr.map(
      Arr.fromIterable(Str.matchAll(PATH_PATTERN)(text)),
      (match) => ({ d: match[1] ?? "", fill: match[2] ?? "" }),
    );
    return { grid, tracks };
  });

describe("the cuts of the Leveret mark", () => {
  it.effect("copy the paths and the colours of the logo files", () =>
    Effect.gen(function* () {
      for (const [cut, file] of CUT_FILES) {
        expect(MARK_CUTS[cut]).toStrictEqual(yield* readLogo(file));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("keep the arch and both ear tracks in every cut, each track with its own colour", () => {
    for (const [cut] of CUT_FILES) {
      const tracks = MARK_CUTS[cut].tracks;
      expect(tracks).toHaveLength(3);
      expect(new Set(Arr.map(tracks, (track) => track.fill)).size).toBe(3);
      const [arch, middle, outer] = Arr.map(tracks, (track) => track.d);
      // The arch has two arcs. An ear track has two arcs and a round tip.
      expect(Str.split("A")(arch ?? "")).toHaveLength(3);
      expect(Str.split("A")(middle ?? "")).toHaveLength(4);
      expect(Str.split("A")(outer ?? "")).toHaveLength(4);
    }
  });

  it("pick the full cut from 40 px, the small cut from 20 px and the micro cut below", () => {
    expect(Arr.map([64, 40, 39, 28, 20, 19, 16], markCutFor)).toStrictEqual([
      "full",
      "full",
      "small",
      "small",
      "small",
      "micro",
      "micro",
    ]);
  });
});

/** A view that draws the mark at the size in its props. */
const MarkView = Html.component({
  name: "MarkView",
  props: Schema.Struct({ size: Schema.Finite }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(leveretMark(h, h.props.size)),
});

layer(TestHost.layer(), { buildPerTest: true })("the mark on the test host", (it) => {
  it.effect("draws three filled tracks on the grid of the cut for each size", () =>
    Effect.gen(function* () {
      const sizes: ReadonlyArray<readonly [number, MarkCut]> = [
        [48, "full"],
        [28, "small"],
        [16, "micro"],
      ];
      for (const [size, cut] of sizes) {
        const play = yield* HtmlPlay.make(MarkView, { size });
        const svg = play.root.get(Locator.tag("svg"));
        const grid = MARK_CUTS[cut].grid;
        expect(svg.attrs?.["data-mark"]).toBe(cut);
        expect(svg.attrs?.["viewBox"]).toBe(`0 0 ${grid} ${grid}`);
        expect(svg.attrs?.["width"]).toBe(String(size));
        expect(
          Arr.map(Locator.all(svg, Locator.tag("path")), (path) => ({
            d: path.attrs?.["d"],
            fill: path.attrs?.["fill"],
          })),
        ).toStrictEqual(MARK_CUTS[cut].tracks);
      }
    }),
  );
});
