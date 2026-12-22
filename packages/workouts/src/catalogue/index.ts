/**
 * The workout catalogue (ADR 0011): one file per template. The web, the API
 * and the MCP tools make each workout with `instantiate`.
 */
import { WORKOUT_VERSION, type Workout } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import type { TemplateParam } from "@leveret/contract/Workouts";
import { TemplateError } from "../Errors.ts";
import { structureName } from "../Name.ts";
import { cpTest } from "./cpTest.ts";
import { easy } from "./easy.ts";
import { long } from "./long.ts";
import { recovery } from "./recovery.ts";
import { repsDistance } from "./repsDistance.ts";
import { repsThreshold } from "./repsThreshold.ts";
import { repsVo2 } from "./repsVo2.ts";
import { steadyReps } from "./steadyReps.ts";
import type { WorkoutTemplate } from "./template.ts";
import { tempo } from "./tempo.ts";

/** The templates in the order of the catalogue. */
export const TEMPLATES: ReadonlyArray<WorkoutTemplate> = [
  easy,
  recovery,
  long,
  tempo,
  steadyReps,
  repsThreshold,
  repsVo2,
  repsDistance,
  cpTest,
];

const checkValue = (param: TemplateParam, value: number): Effect.Effect<void, TemplateError> => {
  if (!Number.isFinite(value) || value < param.min || value > param.max) {
    return Effect.fail(
      new TemplateError({
        code: "out-of-range",
        message: `${param.key} must be from ${param.min} to ${param.max}.`,
      }),
    );
  }
  return Number.isInteger((value - param.min) / param.step)
    ? Effect.void
    : Effect.fail(
        new TemplateError({
          code: "off-step",
          message: `${param.key} must move in steps of ${param.step} from ${param.min}.`,
        }),
      );
};

/** `reps-threshold~count=6`: the template and each value that differs from its default, by key. */
const instanceId = (
  template: WorkoutTemplate,
  values: Readonly<Record<string, number>>,
): string => {
  const changed = Arr.filter(
    template.params,
    (param) => (values[param.key] ?? param.default) !== param.default,
  );
  const parts = Arr.map(
    Arr.sort(
      changed,
      Order.mapInput(Order.String, (param: TemplateParam) => param.key),
    ),
    (param) => `${param.key}=${String(values[param.key])}`,
  );
  return parts.length === 0 ? template.id : `${template.id}~${Arr.join(parts, ",")}`;
};

/** Builds the workout of a template. An absent value takes the default of its parameter. */
export const instantiate = (
  templateId: string,
  values: Readonly<Record<string, number>>,
): Effect.Effect<Workout, TemplateError> =>
  Effect.gen(function* () {
    const found = Arr.findFirst(TEMPLATES, (candidate) => candidate.id === templateId);
    if (Option.isNone(found)) {
      return yield* new TemplateError({
        code: "unknown-template",
        message: `Template ${templateId} does not exist.`,
      });
    }
    const template = found.value;
    for (const [key, value] of Rec.toEntries(values)) {
      const param = Arr.findFirst(template.params, (candidate) => candidate.key === key);
      if (Option.isNone(param)) {
        return yield* new TemplateError({
          code: "unknown-param",
          message: `Template ${templateId} has no parameter ${key}.`,
        });
      }
      yield* checkValue(param.value, value);
    }
    const workout: Workout = {
      version: WORKOUT_VERSION,
      id: instanceId(template, values),
      name: template.name,
      family: template.family,
      elements: template.build(values),
    };
    return { ...workout, name: structureName(workout) };
  });
