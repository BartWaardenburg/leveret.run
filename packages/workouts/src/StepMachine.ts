/**
 * Pure deterministic step state machine shared in behaviour with
 * `swift/LeveretCore/Sources/LeveretCore/StepStateMachine.swift`.
 *
 * Advances through `PreparedRun.steps` on 1 Hz samples, emits lifecycle events,
 * evaluates target zone status, and computes remaining seconds or meters.
 */
import type { PreparedStep, StepTarget } from "@leveret/contract/PreparedRun";

/**
 * One 1 Hz sensor and button sample fed into the step state machine.
 *
 * `elapsedSec` is monotonic moving seconds, and `buttonPressed` is edge-triggered
 * (true only on the tick when the runner pressed the lap/advance button, not held).
 * A press ends the active step, also a step that ends by time or by distance. A press
 * in the first `LATE_BUTTON_SECONDS` after an automatic end does nothing.
 */
export interface StepSample {
  readonly elapsedSec: number;
  readonly distanceM: number;
  readonly powerW: number | null;
  readonly buttonPressed: boolean;
}

/** Runner status relative to the active step's target range. */
export type TargetZoneStatus = "under" | "in-target" | "over" | "none";

/** Remaining extent of the active step. */
export type StepRemaining =
  | { readonly type: "seconds"; readonly value: number }
  | { readonly type: "meters"; readonly value: number }
  | { readonly type: "open" };

/** Lifecycle event emitted when a step starts, completes, or the workout completes. */
export type StepEvent =
  | {
      readonly type: "StepStarted";
      readonly stepIndex: number;
      readonly stepName: string;
      readonly elapsedSec: number;
    }
  | {
      readonly type: "StepCompleted";
      readonly stepIndex: number;
      readonly stepName: string;
      readonly elapsedSec: number;
    }
  | {
      readonly type: "WorkoutCompleted";
      readonly elapsedSec: number;
    };

/** Immutable state of the step state machine between samples. */
export interface StepMachineState {
  readonly status: "idle" | "active" | "completed";
  readonly activeStepIndex: number | null;
  readonly stepStartElapsedSec: number;
  readonly stepStartDistanceM: number;
  /** Moment at which the step before the active step reached its own end. It is `null` after a press. */
  readonly autoEndElapsedSec: number | null;
  readonly zoneStatus: TargetZoneStatus;
  readonly remaining: StepRemaining | null;
}

/** Result of advancing the step state machine by one sample. */
export interface StepTransitionResult {
  readonly state: StepMachineState;
  readonly events: ReadonlyArray<StepEvent>;
}

/**
 * Seconds after an automatic step end in which a press does nothing. The runner pressed
 * for the step that just ended, so the press must not end the new step.
 */
const LATE_BUTTON_SECONDS = 2;

interface StepCursor {
  stepIndex: number;
  stepStartElapsedSec: number;
  stepStartDistanceM: number;
  autoEndElapsedSec: number | null;
  buttonConsumed: boolean;
}

/** Creates the initial state for a list of prepared steps. */
export const createStepMachineState = (steps: ReadonlyArray<PreparedStep>): StepMachineState => ({
  status: steps.length === 0 ? "completed" : "idle",
  activeStepIndex: null,
  stepStartElapsedSec: 0,
  stepStartDistanceM: 0,
  autoEndElapsedSec: null,
  zoneStatus: "none",
  remaining: null,
});

const completedState = (
  stepStartElapsedSec: number,
  stepStartDistanceM: number,
): StepMachineState => ({
  status: "completed",
  activeStepIndex: null,
  stepStartElapsedSec,
  stepStartDistanceM,
  autoEndElapsedSec: null,
  zoneStatus: "none",
  remaining: null,
});

/** The zone of a power reading. The watts count as whole numbers, as the runner sees them. */
const evaluateZoneStatus = (target: StepTarget, powerW: number | null): TargetZoneStatus => {
  if (target.type !== "power" || powerW === null || !Number.isFinite(powerW)) {
    return "none";
  }
  const watts = Math.round(powerW);
  if (watts < target.minWatts) {
    return "under";
  }
  if (watts > target.maxWatts) {
    return "over";
  }
  return "in-target";
};

const computeRemaining = (
  step: PreparedStep,
  sample: StepSample,
  stepStartElapsedSec: number,
  stepStartDistanceM: number,
): StepRemaining => {
  switch (step.end.type) {
    case "time": {
      const raw = step.end.seconds - (sample.elapsedSec - stepStartElapsedSec);
      return {
        type: "seconds",
        value: Number.isFinite(raw) ? Math.max(0, raw) : 0,
      };
    }
    case "distance": {
      const raw = step.end.meters - (sample.distanceM - stepStartDistanceM);
      return {
        type: "meters",
        value: Number.isFinite(raw) ? Math.max(0, raw) : 0,
      };
    }
    case "button":
      return { type: "open" };
  }
};

/** Tells if the step reached its own end. A step that ends on the button has none. */
const reachedEnd = (step: PreparedStep, cursor: StepCursor, sample: StepSample): boolean => {
  switch (step.end.type) {
    case "time":
      return sample.elapsedSec - cursor.stepStartElapsedSec >= step.end.seconds;
    case "distance":
      return sample.distanceM - cursor.stepStartDistanceM >= step.end.meters;
    case "button":
      return false;
  }
};

/**
 * Ends the step at its own end, or at a press of the button. A press counts
 * for the step that was active at the press: when that step reaches its own
 * end on the same sample, the press does not end the next step too. The same
 * holds for a press on the first samples after such an end.
 */
const tryCompleteStep = (step: PreparedStep, cursor: StepCursor, sample: StepSample): boolean => {
  const ended = reachedEnd(step, cursor, sample);
  if (!ended && (!sample.buttonPressed || cursor.buttonConsumed)) {
    return false;
  }
  cursor.buttonConsumed = true;
  cursor.autoEndElapsedSec = ended ? sample.elapsedSec : null;
  cursor.stepStartElapsedSec =
    ended && step.end.type === "time"
      ? cursor.stepStartElapsedSec + step.end.seconds
      : sample.elapsedSec;
  cursor.stepStartDistanceM =
    ended && step.end.type === "distance"
      ? cursor.stepStartDistanceM + step.end.meters
      : sample.distanceM;
  return true;
};

const openCursor = (
  state: StepMachineState,
  steps: ReadonlyArray<PreparedStep>,
  sample: StepSample,
  events: Array<StepEvent>,
): StepCursor | null => {
  if (state.status === "idle") {
    const firstStep = steps[0];
    if (firstStep === undefined) {
      events.push({ type: "WorkoutCompleted", elapsedSec: sample.elapsedSec });
      return null;
    }
    events.push({
      type: "StepStarted",
      stepIndex: 0,
      stepName: firstStep.name,
      elapsedSec: sample.elapsedSec,
    });
    return {
      stepIndex: 0,
      stepStartElapsedSec: sample.elapsedSec,
      stepStartDistanceM: sample.distanceM,
      autoEndElapsedSec: null,
      buttonConsumed: false,
    };
  }
  if (state.activeStepIndex === null) {
    return null;
  }
  return {
    stepIndex: state.activeStepIndex,
    stepStartElapsedSec: state.stepStartElapsedSec,
    stepStartDistanceM: state.stepStartDistanceM,
    autoEndElapsedSec: state.autoEndElapsedSec,
    buttonConsumed:
      state.autoEndElapsedSec !== null &&
      sample.elapsedSec - state.autoEndElapsedSec <= LATE_BUTTON_SECONDS,
  };
};

/**
 * Advances the step state machine by one sample and returns the next state
 * together with any step or workout transition events emitted on this tick.
 */
export const advanceStepMachine = (
  state: StepMachineState,
  steps: ReadonlyArray<PreparedStep>,
  sample: StepSample,
): StepTransitionResult => {
  if (
    state.status === "completed" ||
    !Number.isFinite(sample.elapsedSec) ||
    !Number.isFinite(sample.distanceM)
  ) {
    return { state, events: [] };
  }

  const events: Array<StepEvent> = [];
  const cursor = openCursor(state, steps, sample, events);
  if (cursor === null) {
    return {
      state: completedState(sample.elapsedSec, sample.distanceM),
      events,
    };
  }

  while (cursor.stepIndex < steps.length) {
    const step = steps[cursor.stepIndex];
    if (step === undefined || !tryCompleteStep(step, cursor, sample)) {
      break;
    }

    events.push({
      type: "StepCompleted",
      stepIndex: cursor.stepIndex,
      stepName: step.name,
      elapsedSec: sample.elapsedSec,
    });

    cursor.stepIndex += 1;
    const nextStep = steps[cursor.stepIndex];
    if (nextStep === undefined) {
      events.push({ type: "WorkoutCompleted", elapsedSec: sample.elapsedSec });
      return {
        state: completedState(cursor.stepStartElapsedSec, cursor.stepStartDistanceM),
        events,
      };
    }

    events.push({
      type: "StepStarted",
      stepIndex: cursor.stepIndex,
      stepName: nextStep.name,
      elapsedSec: sample.elapsedSec,
    });
  }

  const activeStep = steps[cursor.stepIndex];
  if (activeStep === undefined) {
    return {
      state: completedState(cursor.stepStartElapsedSec, cursor.stepStartDistanceM),
      events,
    };
  }

  return {
    state: {
      status: "active",
      activeStepIndex: cursor.stepIndex,
      stepStartElapsedSec: cursor.stepStartElapsedSec,
      stepStartDistanceM: cursor.stepStartDistanceM,
      autoEndElapsedSec: cursor.autoEndElapsedSec,
      zoneStatus: evaluateZoneStatus(activeStep.target, sample.powerW),
      remaining: computeRemaining(
        activeStep,
        sample,
        cursor.stepStartElapsedSec,
        cursor.stepStartDistanceM,
      ),
    },
    events,
  };
};
