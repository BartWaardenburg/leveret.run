/**
 * Workout catalogue, names, totals, compilation, validation, and shared step state machine.
 */
export { instantiate, TEMPLATES } from "./catalogue/index.ts";
export type { WorkoutTemplate } from "./catalogue/template.ts";
export { THRESHOLD_5X4M_WORKOUT } from "./Catalogue.ts";
export {
  compileWorkout,
  compileWorkoutWithSummary,
  plannedDurationSeconds,
  type CompiledWorkout,
  type CompileWorkoutOptions,
  workNames,
} from "./Compiler.ts";
export {
  TemplateError,
  TemplateErrorCode,
  WorkoutCompileError,
  WorkoutCompileErrorCode,
  WorkoutValidationError,
  WorkoutValidationErrorCode,
} from "./Errors.ts";
export { stepWatts } from "./Intensity.ts";
export { extentProblem } from "./Limits.ts";
export { shownName, structureName } from "./Name.ts";
export {
  advanceStepMachine,
  createStepMachineState,
  type StepEvent,
  type StepMachineState,
  type StepRemaining,
  type StepSample,
  type StepTransitionResult,
  type TargetZoneStatus,
} from "./StepMachine.ts";
export { countSteps, flattenSteps, plannedWork, type PlannedWorkStep } from "./Steps.ts";
export { plannedTotals } from "./Totals.ts";
export { validateWorkout, type RunnerPhysiology } from "./Validation.ts";
export { type GenerationRunner } from "./generate/Bench.ts";
export { mondayOf, RUN_DAY_WEEKS, type RunDays, usualRunDays } from "./generate/Calendar.ts";
export {
  type CourseRun,
  type CourseWeek,
  type FullCourseWeek,
  LEVEL_WEEKS,
  type PastWeek,
  type PlanCourse,
} from "./generate/Course.ts";
export { distanceKmOf } from "./generate/LongRun.ts";
export { type KeptRun, type RecordedRun } from "./generate/Marks.ts";
export {
  type BuiltPlan,
  buildPlan,
  type GeneratedRun,
  type GeneratedWeek,
  MAX_PLAN_WEEKS,
  type OpenRun,
  type PlanInput,
  type RaceRefusal,
  raceRefusal,
} from "./generate/Plan.ts";
export { type TemplateRun, type TemplateValues } from "./generate/Progress.ts";
export {
  suggestToday,
  type TodayCandidate,
  type TodayInput,
  type TodayRule,
  type TodaySuggestion,
} from "./generate/Today.ts";
export {
  GeneratedWorkoutError,
  GeneratedWorkoutErrorCode,
  validateGenerated,
} from "./generate/Validate.ts";
