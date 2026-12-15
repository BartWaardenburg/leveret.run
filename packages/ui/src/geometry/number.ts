/**
 * Number rules shared by the geometry modules. Every coordinate goes through
 * `coordinate`, so no output holds `NaN`, an infinity or `-0`, and the Swift
 * implementation can reproduce each value from the shared vectors.
 */

/** A finite input value, or `null` for a missing, `NaN` or infinite one. */
export const finiteOrNull = (value: number | null | undefined): number | null =>
  value === null || value === undefined || !Number.isFinite(value) ? null : value;

/** A value inside `[low, high]`. A value that is not finite becomes `low`. */
export const clamp = (value: number, low: number, high: number): number =>
  Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : low;

/** A coordinate rounded to two decimals. A value that is not finite becomes 0. */
export const coordinate = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const scaled = value * 100;
  if (!Number.isFinite(scaled)) {
    return value === 0 ? 0 : value;
  }
  const rounded = Math.round(scaled) / 100;
  return rounded === 0 ? 0 : rounded;
};

/** A size that is finite and not negative. */
export const size = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);
