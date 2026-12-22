/**
 * The heart rate and pace targets of the steps of a watch recording. The user
 * store keeps only the power target of a step, so these values come from the
 * header of the original recording.
 */
import type { RecordingStepEvent } from "@leveret/contract/Recording";
import type { RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";

/** Tells if a step has a share in target and no power target, so another target gave the share. */
const lacksTarget = (step: RunStepResult): boolean =>
  step.inTargetPct !== null && step.plannedMinPowerW === null;

/** Tells if one of the steps has a target that the user store does not keep. */
export const lackTargets = (steps: ReadonlyArray<RunStepResult>): boolean =>
  Arr.some(steps, lacksTarget);

const withTarget = (step: RunStepResult, target: RecordingStepEvent["target"]): RunStepResult => {
  switch (target.type) {
    case "heartRate":
      return {
        ...step,
        plannedMinHeartRateBpm: target.minBeatsPerMinute,
        plannedMaxHeartRateBpm: target.maxBeatsPerMinute,
      };
    case "pace":
      return {
        ...step,
        plannedMinPaceSecPerKm: target.minSecondsPerKilometer,
        plannedMaxPaceSecPerKm: target.maxSecondsPerKilometer,
      };
    case "power":
    case "none":
      return step;
  }
};

/** The steps with the heart rate or the pace target of their event in the recording. */
export const withRecordedTargets = (
  steps: ReadonlyArray<RunStepResult>,
  events: ReadonlyArray<RecordingStepEvent>,
): ReadonlyArray<RunStepResult> =>
  Arr.map(steps, (step) =>
    Option.match(
      Arr.findFirst(
        events,
        (event) => event.stepIndex === step.stepIndex && event.startedAtSec === step.startedAtSec,
      ),
      { onNone: () => step, onSome: (event) => withTarget(step, event.target) },
    ),
  );
