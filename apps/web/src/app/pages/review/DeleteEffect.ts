import type { RunDeleteEffect } from "@leveret/contract/Runs";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { formAlert } from "../../alertView.ts";
import { compareTable } from "../../compareTable.ts";
import { numberText, signedWhole, standardDistance, wholeChange } from "../../format.ts";
import { GetDeleteEffect, GetSettings, keptResult, userQueryArgs } from "../../leveret.ts";
import { POWER_SOURCE_NAMES } from "../../runStats.ts";
import { distanceNumber, unitOf } from "../../units.ts";
import { loading } from "../../view.ts";

/** A value that a delete can change, and its change. */
interface Change {
  readonly key: string;
  readonly name: string;
  readonly note?: string;
  readonly change: string;
}

/** The change of a count or of a rounded value. A change of zero is no row. */
const changeRow = (key: string, name: string, change: string): ReadonlyArray<Change> =>
  change === "0" ? [] : [{ key, name, change }];

/**
 * The change of the critical power in use, with its power source. Values of
 * two power sources have no difference, so the row then shows the new value.
 */
const criticalPowerRow = ({
  before,
  after,
}: RunDeleteEffect["criticalPower"]): ReadonlyArray<Change> => {
  const row = { key: "cp", name: "CP (W)" };
  if (after === undefined) {
    return before === undefined
      ? []
      : [{ ...row, note: POWER_SOURCE_NAMES[before.powerSource], change: "Unavailable" }];
  }
  const source = POWER_SOURCE_NAMES[after.powerSource];
  if (before === undefined) {
    return [{ ...row, note: source, change: numberText(after.watts) }];
  }
  return before.powerSource === after.powerSource
    ? Arr.map(changeRow("cp", row.name, wholeChange(before.watts, after.watts)), (change) => ({
        ...change,
        note: source,
      }))
    : [
        {
          ...row,
          note: POWER_SOURCE_NAMES[before.powerSource],
          change: `${numberText(after.watts)} ${source}`,
        },
      ];
};

/** The values that a delete changes. A value that stays the same has no row. */
const changesOf = (
  effect: RunDeleteEffect,
  shoeDistanceM: number | null,
  unit: DistanceUnit,
): ReadonlyArray<Change> => {
  const {
    recordDistancesM: records,
    weekLoad,
    criticalPower,
    stretchAttempts,
    scheduledRunId,
  } = effect;
  const names = Arr.map(records, (distanceM) => standardDistance(distanceM).name);
  return [
    ...changeRow("records", `PR (${Arr.join(names, ", ")})`, signedWhole(-records.length)),
    ...criticalPowerRow(criticalPower),
    ...changeRow("load", "Week load", wholeChange(weekLoad?.before ?? 0, weekLoad?.after ?? 0)),
    ...(shoeDistanceM === null
      ? []
      : changeRow("shoe", `Shoe (${unit})`, `\u2212${distanceNumber(shoeDistanceM, unit)}`)),
    ...changeRow("attempts", "Stretch attempts", signedWhole(-stretchAttempts)),
    ...(scheduledRunId === undefined
      ? []
      : [{ key: "planned", name: "Planned run", change: "Not done" }]),
  ];
};

/**
 * The values of the runner that change when a run goes to Trash. The delete
 * does not wait for them, so a failed read shows an alert only.
 */
export const DeleteEffect = Html.component({
  name: "DeleteEffect",
  props: Schema.Struct({
    userId: Schema.String,
    runId: Schema.String,
    /** The distance that the shoe of the run loses, or `null` for a run without a shoe. */
    shoeDistanceM: Schema.NullOr(Schema.Finite),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    effect: {
      query: GetDeleteEffect,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      h.div.class("rr-delete-effect").children(
        AsyncResult.match(keptResult(h.queries.effect), {
          onInitial: () => loading(h),
          onFailure: () => formAlert(h, "Changes not available."),
          onSuccess: ({ value }) => {
            const changes = changesOf(value, h.props.shoeDistanceM, unitOf(h.queries.settings));
            return changes.length === 0
              ? null
              : compareTable(h, {
                  label: "Changes",
                  columns: ["Measure", "Change"],
                  strong: [0],
                  rows: Arr.map(changes, ({ key, name, note, change }) => ({
                    key,
                    name,
                    note,
                    cells: [change],
                  })),
                });
          },
        }),
      ),
  })
  .pipe(Component.provide(Layer.mergeAll(GetDeleteEffect.layer, GetSettings.layer)));
