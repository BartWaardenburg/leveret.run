import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";

/**
 * The paths of every number in `value` that is `NaN`, infinite or `-0`.
 * A chart attribute takes each of these numbers, so the list must be empty.
 */
export const badNumbers = (value: unknown, path = "$"): ReadonlyArray<string> => {
  if (Predicate.isNumber(value)) {
    return Number.isFinite(value) && !Object.is(value, -0) ? [] : [`${path} = ${value}`];
  }
  if (Arr.isArray(value)) {
    return Arr.flatMap(value, (item, index) => badNumbers(item, `${path}[${index}]`));
  }
  if (Predicate.isObject(value)) {
    return Arr.flatMap(Rec.toEntries({ ...value }), ([key, item]) =>
      badNumbers(item, `${path}.${key}`),
    );
  }
  return [];
};
