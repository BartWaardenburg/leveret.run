/**
 * The device that measured the running power of a FIT file. Only a device or a
 * field that gives the stored power decides. The name of the watch tells who
 * recorded the run, and a pod can be only a speed sensor next to the power of
 * the watch. Such a file stays `unknown`.
 */
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import type { ParsedFit } from "fit-file-parser";

/** The power source that a file tells. */
export type FilePowerSource = "pod" | "unknown";

/** The developer fields of a record that only a running pod writes. */
const POD_FIELDS: ReadonlyArray<string> = [
  "Form Power",
  "form_power",
  "formPower",
  "Leg Spring Stiffness",
  "leg_spring_stiffness",
  "legSpringStiffness",
  "Air Power",
  "air_power",
  "airPower",
];

/** The ANT+ number of a power meter in the FIT profile. */
const BIKE_POWER = 11;

/** The largest difference in watts between two fields with the power of one device. */
const SAME_POWER_W = 1;

const positive = (record: object, key: string): boolean => {
  const value: unknown = Reflect.get(record, key);
  return Predicate.isNumber(value) && Number.isFinite(value) && value > 0;
};

/**
 * Tells if the native power of a record differs from the power of the
 * developer field. The run then holds the power of the watch, next to the
 * values of a pod.
 */
const hasOtherNativePower = (record: object): boolean => {
  const native: unknown = Reflect.get(record, "power");
  const developer: unknown = Reflect.get(record, "Power");
  return (
    Predicate.isNumber(native) &&
    Predicate.isNumber(developer) &&
    Math.abs(native - developer) > SAME_POWER_W
  );
};

/** A power meter on a radio link. A pod that is only a speed sensor has another type. */
const isPowerMeter = (device: NonNullable<ParsedFit["device_infos"]>[number]): boolean => {
  // The parser gives the name of the type when it knows the name, else its number.
  const type: unknown = device.device_type;
  return type === "bike_power" || type === BIKE_POWER;
};

/** The messages of a FIT file that tell the source. */
export type PowerSourceMessages = Pick<ParsedFit, "records" | "file_ids" | "device_infos">;

/**
 * Tells if a pod wrote the stored power into its developer field. The store
 * takes the native power first, so that power is missing or the same.
 */
const isPodFieldStored = (records: NonNullable<ParsedFit["records"]>): boolean => {
  const powered = Arr.filter(
    records,
    (record) => positive(record, "power") || positive(record, "Power"),
  );
  const fromField = Arr.filter(
    powered,
    (record) => positive(record, "Power") && !hasOtherNativePower(record),
  );
  return (
    fromField.length * 2 > powered.length &&
    Arr.some(records, (record) => Arr.some(POD_FIELDS, (field) => positive(record, field)))
  );
};

/** Reads the power source of a FIT file. */
export const fitPowerSource = (parsed: PowerSourceMessages): FilePowerSource => {
  const records = parsed.records ?? [];
  const compared = Arr.filter(
    records,
    (record) => positive(record, "power") && positive(record, "Power"),
  );
  if (Arr.filter(compared, hasOtherNativePower).length * 2 > compared.length) {
    return "unknown";
  }
  const isPod =
    Arr.some(parsed.file_ids ?? [], (file) => file.manufacturer === "stryd") ||
    Arr.some(parsed.device_infos ?? [], isPowerMeter) ||
    isPodFieldStored(records);
  return isPod ? "pod" : "unknown";
};
