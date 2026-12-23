/** The settings of the router of the API Worker. */
import type * as FindMyWay from "effect/http/FindMyWay";

/** The longest identifier of a passkey in bytes, from the WebAuthn standard. */
const MAX_CREDENTIAL_ID_BYTES = 1023;

/**
 * The default of the router is 100 characters for a path parameter. The path of
 * a passkey holds its identifier in base64url, which is longer for some keys.
 */
export const API_ROUTER_CONFIG: Partial<FindMyWay.RouterConfig> = {
  maxParamLength: Math.ceil((MAX_CREDENTIAL_ID_BYTES * 4) / 3),
};
