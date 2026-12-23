/**
 * Mappings and checks that the HTTP API and the MCP endpoint share: the
 * contract run summary of a stored run, and the domain check of a plan.
 */
import type { PutTrainingPlanRequest } from "@leveret/contract/Plan";
import type { RunSummary } from "@leveret/contract/Runs";
import {
  MAX_MANUAL_CP_WATTS,
  MIN_MANUAL_CP_WATTS,
  MAX_ZONE_BOUNDARY_PCT,
  MIN_ZONE_BOUNDARY_PCT,
  type UpdateSettingsRequest,
  ZONE_BOUNDARY_COUNT,
} from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { isCalendarDate, isTimeZone } from "../time/localDate.ts";
import type { StoredList, StoredRun } from "../userStore/schema.ts";

/** Maps a stored run to the contract `RunSummary`. Empty optional fields stay absent. */
export const toRunSummary = (run: StoredRun): RunSummary => ({
  id: run.id,
  sourceId: run.sourceId,
  filename: run.filename,
  startedAt: run.startedAt,
  durationSec: run.durationSec,
  distanceM: run.distanceM,
  averagePowerW: run.averagePowerW,
  maxPowerW: run.maxPowerW,
  averageHeartRateBpm: run.averageHeartRateBpm,
  maxHeartRateBpm: run.maxHeartRateBpm,
  averageSpeedMps: run.averageSpeedMps,
  averageCadenceSpm: run.averageCadenceSpm,
  elevationGainM: run.elevationGainM,
  strydCpWatts: run.strydCpWatts,
  powerSource: run.powerSource,
  load: run.load,
  ...(run.loadBasis === null ? {} : { loadBasis: run.loadBasis }),
  ...(run.cpWatts === null ? {} : { cpWatts: run.cpWatts }),
  ...(run.family === null ? {} : { family: run.family }),
  ...(run.title === null ? {} : { title: run.title }),
  ...(run.shoeId === null ? {} : { shoeId: run.shoeId }),
  ...(run.effort === null ? {} : { effort: run.effort }),
  ...(run.note === null ? {} : { note: run.note }),
  ...(run.surface === null ? {} : { surface: run.surface }),
  ...(run.decouplingPct === null ? {} : { decouplingPct: run.decouplingPct }),
  ...(run.efficiencyWPerBpm === null ? {} : { efficiencyWPerBpm: run.efficiencyWPerBpm }),
  ...(run.weather === null ? {} : { weather: run.weather }),
  isRace: run.isRace,
  raceMark: run.raceMark,
  ...(run.scheduledRunId === null ? {} : { scheduledRunId: run.scheduledRunId }),
  localDate: run.localDate,
  timeZone: run.timeZone,
  signature64: {
    paceSecPerKm: Arr.fromIterable(run.signature64.paceSecPerKm),
    heartRateBpm: Arr.fromIterable(run.signature64.heartRateBpm),
  },
  bestPowers: Arr.map(run.bestPowers, (bp) => ({
    durationSec: bp.durationSec,
    watts: bp.watts,
  })),
  changeSeq: run.changeSeq,
});

/** An optional key with identifiers, absent without one. */
export const idsKey = <Key extends string>(
  key: Key,
  ids: ReadonlyArray<string>,
): { readonly [K in Key]?: ReadonlyArray<string> } =>
  ids.length === 0 ? {} : Rec.singleton(key, ids);

/** The key that names the presented items that lack a stored part. */
export const incompleteKey = (
  items: ReadonlyArray<{ readonly id: string }>,
  incompleteIds: ReadonlyArray<string>,
): { readonly incompleteIds?: ReadonlyArray<string> } =>
  idsKey(
    "incompleteIds",
    Arr.filter(incompleteIds, (id) => Arr.some(items, (item) => item.id === id)),
  );

/** The items of a list that the contract accepts, and the key that names the others. */
export const presentList = <Item extends { readonly id: string }, A>(
  { items, unreadableIds }: StoredList<Item>,
  schema: Schema.Codec<A, unknown>,
  present: (item: Item) => A,
): {
  readonly items: ReadonlyArray<A>;
  readonly unreadable: { readonly unreadableIds?: ReadonlyArray<string> };
} => {
  const isValid = Schema.is(schema);
  const [presented, refusedIds] = Arr.partition(items, (item) => {
    const value = present(item);
    return isValid(value) ? Result.succeed(value) : Result.fail(item.id);
  });
  const ids = [...unreadableIds, ...refusedIds];
  return { items: presented, unreadable: idsKey("unreadableIds", ids) };
};

/** The first date of a plan that names no day of the calendar, or `null`. */
const planDateProblem = ({
  adaptations,
  blockWeeks,
  goalRace,
}: PutTrainingPlanRequest): string | null => {
  const dates = [
    ...(goalRace === null ? [] : [{ name: "Goal race date", date: goalRace.date }]),
    ...Arr.map(blockWeeks, ({ startDate, weekNumber }) => ({
      name: `Week ${weekNumber} startDate`,
      date: startDate,
    })),
    ...Arr.flatMap(adaptations, ({ endDate, id, startDate }) => [
      { name: `Adaptation ${id} startDate`, date: startDate },
      { name: `Adaptation ${id} endDate`, date: endDate },
    ]),
  ];
  return Option.match(
    Arr.findFirst(dates, ({ date }) => !isCalendarDate(date)),
    { onNone: () => null, onSome: ({ name }) => `${name} must be a day of the calendar.` },
  );
};

/**
 * The domain problem of a plan, or `null` when the plan is valid: a date that
 * does not exist, a goal race with a minimum target above its maximum, or an
 * adaptation that ends before it starts.
 */
export const planInputProblem = (plan: PutTrainingPlanRequest): string | null => {
  const dateProblem = planDateProblem(plan);
  if (dateProblem !== null) {
    return dateProblem;
  }
  if (plan.goalRace !== null && plan.goalRace.targetMinSec > plan.goalRace.targetMaxSec) {
    return "Goal race targetMinSec cannot exceed targetMaxSec.";
  }
  const reversed = Arr.findFirst(
    plan.adaptations,
    (adaptation) => adaptation.startDate > adaptation.endDate,
  );
  return reversed._tag === "Some"
    ? `Adaptation ${reversed.value.id} startDate cannot be after endDate.`
    : null;
};

const zoneBoundariesProblem = (boundaries: ReadonlyArray<number>): string | null => {
  if (boundaries.length !== ZONE_BOUNDARY_COUNT) {
    return `zoneBoundariesPct needs ${ZONE_BOUNDARY_COUNT} values.`;
  }
  const outside = Arr.some(
    boundaries,
    (value) => value < MIN_ZONE_BOUNDARY_PCT || value > MAX_ZONE_BOUNDARY_PCT,
  );
  if (outside) {
    return `Each zone boundary must be from ${MIN_ZONE_BOUNDARY_PCT} to ${MAX_ZONE_BOUNDARY_PCT}.`;
  }
  return Arr.some(boundaries, (value, index) => index > 0 && value <= (boundaries[index - 1] ?? 0))
    ? "The zone boundaries must rise."
    : null;
};

const manualCpProblem = (watts: number | null | undefined): string | null =>
  typeof watts === "number" && (watts < MIN_MANUAL_CP_WATTS || watts > MAX_MANUAL_CP_WATTS)
    ? `Manual critical power must be from ${MIN_MANUAL_CP_WATTS} to ${MAX_MANUAL_CP_WATTS} watts.`
    : null;

/** The domain problem of a settings update, or `null` when the update is valid. */
export const settingsInputProblem = (patch: UpdateSettingsRequest): string | null => {
  if (patch.timeZone !== undefined && !isTimeZone(patch.timeZone)) {
    return `Time zone ${patch.timeZone} is not known.`;
  }
  const cpProblem = manualCpProblem(patch.manualCpWatts);
  return cpProblem !== null || patch.zoneBoundariesPct === undefined
    ? cpProblem
    : zoneBoundariesProblem(patch.zoneBoundariesPct);
};
