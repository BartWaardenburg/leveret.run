/**
 * Workout compilation, validation, starter catalogue, and shared step state machine.
 */
export { findStarterWorkout, STARTER_WORKOUTS, THRESHOLD_5X4M_WORKOUT } from "./Catalogue.ts";
export {
  compileWorkout,
  compileWorkoutWithSummary,
  plannedDurationSeconds,
  type CompiledWorkout,
  type CompileWorkoutOptions,
} from "./Compiler.ts";
export {
  WorkoutCompileError,
  WorkoutCompileErrorCode,
  WorkoutValidationError,
  WorkoutValidationErrorCode,
} from "./Errors.ts";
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
export { validateWorkout, type RunnerPhysiology } from "./Validation.ts";
