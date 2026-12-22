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
} from "./Compiler.ts";
export {
  TemplateError,
  TemplateErrorCode,
  WorkoutCompileError,
  WorkoutCompileErrorCode,
  WorkoutValidationError,
  WorkoutValidationErrorCode,
} from "./Errors.ts";
export { extentProblem } from "./Limits.ts";
export { structureName } from "./Name.ts";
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
export { countSteps, flattenSteps } from "./Steps.ts";
export { plannedTotals } from "./Totals.ts";
export { validateWorkout, type RunnerPhysiology } from "./Validation.ts";
