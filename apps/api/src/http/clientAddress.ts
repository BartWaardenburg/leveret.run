/** The address that the limits of a caller without a session count. */
import * as Arr from "effect/Array";
import * as Str from "effect/String";

/** The groups of 16 bits that name the network of an IPv6 address: a `/64`. */
const NETWORK_GROUPS = 4;
const ADDRESS_GROUPS = 8;

const groupsOf = (text: string): ReadonlyArray<string> => (text === "" ? [] : Str.split(":")(text));

/**
 * The network of an IPv6 address. One connection has all addresses of its
 * `/64`, so a limit for one address would stop nobody.
 */
const networkOf = (address: string): string => {
  const [head, tail] = Str.split("::")(address);
  const first = groupsOf(head);
  const last = tail === undefined ? [] : groupsOf(tail);
  const zeros = Arr.makeBy(Math.max(1, ADDRESS_GROUPS - first.length - last.length), () => "0");
  const groups = tail === undefined ? first : [...first, ...zeros, ...last];
  const network = Arr.map(Arr.take(groups, NETWORK_GROUPS), (group) =>
    Str.replace(/^0+(?=.)/u, "")(Str.toLowerCase(group)),
  );
  return `${Arr.join(network, ":")}::/64`;
};

/**
 * The key of the caller for a limit. Cloudflare writes `cf-connecting-ip` at
 * its edge, and the web Worker passes it on. A local stack has no address.
 */
export const clientAddressKey = (headers: Readonly<Record<string, string | undefined>>): string => {
  const direct = Str.trim(headers["cf-connecting-ip"] ?? "");
  const address =
    direct === "" ? Str.trim(Str.split(",")(headers["x-forwarded-for"] ?? "")[0]) : direct;
  if (address === "") {
    return "local";
  }
  return Str.includes(":")(address) ? networkOf(address) : address;
};
