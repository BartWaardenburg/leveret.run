/**
 * RFC 9110 section 13.1.2 weak `if-none-match` entity tag comparison.
 */
import * as Arr from "effect/Array";
import * as Str from "effect/String";

/** A quoted entity tag. */
export const quotedEtag = (etag: string): string => `"${etag}"`;

/** One entity tag of an `if-none-match` list. The quotes of a tag can hold a comma. */
const ENTITY_TAG = /(?:W\/)?"[^"]*"/gu;

/** An entity tag without the weak prefix `W/`. */
const opaqueTag = (tag: string): string => (Str.startsWith("W/")(tag) ? Str.slice(2)(tag) : tag);

/**
 * Tells if an `if-none-match` header matches a quoted entity tag using weak
 * comparison: `W/"x"` matches `"x"`, and `*` matches any tag.
 */
export const etagMatches = (ifNoneMatch: string | undefined, quotedTag: string): boolean => {
  if (ifNoneMatch === undefined) {
    return false;
  }
  return (
    Str.trim(ifNoneMatch) === "*" ||
    Arr.some(
      Arr.fromIterable(Str.matchAll(ENTITY_TAG)(ifNoneMatch)),
      ([tag]) => opaqueTag(tag) === opaqueTag(quotedTag),
    )
  );
};
