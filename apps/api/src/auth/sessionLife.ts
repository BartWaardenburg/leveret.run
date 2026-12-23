/** The rules for the end of a session (ADR 0009). */
import type { SessionScope } from "@leveret/contract/Auth";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The time from the last use of a session to its end. A watch can go without its phone for weeks. */
const IDLE_LIFE_MS: Readonly<Record<SessionScope, number>> = {
  full: 30 * DAY_MS,
  watch: 90 * DAY_MS,
};

/** The longest life of a session, from the sign-in or the pairing. */
export const MAX_LIFE_MS = 365 * DAY_MS;

/** An extension moves the end by more than this time, so a session in use writes once a day at most. */
export const EXTENSION_STEP_MS = DAY_MS;

/** The end of a session that started at `createdAt` and that the runner uses at `nowMs`. */
export const sessionEnd = (scope: SessionScope, createdAt: number, nowMs: number): number =>
  Math.min(nowMs + IDLE_LIFE_MS[scope], createdAt + MAX_LIFE_MS);

/** The time for which a passkey check opens the sensitive actions of its session. */
export const PASSKEY_CHECK_LIFE_MS = 10 * 60 * 1000;

/** Tells if a passkey check still counts at `atMs`. A session without a check has `null`. */
export const isPasskeyCheckValid = (checkedAt: number | null, atMs: number): boolean =>
  checkedAt !== null && atMs - checkedAt <= PASSKEY_CHECK_LIFE_MS;
