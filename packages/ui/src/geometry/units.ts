/** The unit of a distance on the screen. Data stays metric: metres, and seconds per kilometre. */
export type DistanceUnit = "km" | "mi";

/** The metres in one distance unit. */
export const METRES_PER_UNIT: Readonly<Record<DistanceUnit, number>> = { km: 1000, mi: 1609.344 };
