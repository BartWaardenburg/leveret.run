/**
 * The changes to the OpenAPI document that the Swift generator needs
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import { OPEN_DOCUMENT_SCHEMAS } from "./PreparedRunV2.ts";

type JsonObject = Readonly<Record<string, unknown>>;

const isJsonObject = (value: unknown): value is JsonObject =>
  Predicate.isObject(value) && !Arr.isArray(value);

const isNullSchema = (schema: unknown): boolean =>
  isJsonObject(schema) && schema["type"] === "null";

/** The schema X of `anyOf: [X, null]`, or `undefined` for each other schema. */
const nullableMember = (schema: unknown): JsonObject | undefined => {
  if (!isJsonObject(schema) || !Arr.isArray(schema["anyOf"])) {
    return undefined;
  }
  const members: ReadonlyArray<unknown> = schema["anyOf"];
  const others = Arr.filter(members, (member) => !isNullSchema(member));
  const [only] = others;
  return others.length === 1 && others.length < members.length && isJsonObject(only)
    ? only
    : undefined;
};

/** A reference has no `type`, so only an absent key can show that it has no value. */
const isNullableReference = (schema: unknown): boolean =>
  nullableMember(schema)?.["$ref"] !== undefined;

const withoutNullUnion = (schema: JsonObject): JsonObject => {
  const member = nullableMember(schema);
  if (member === undefined) {
    return schema;
  }
  const outer = Rec.remove(schema, "anyOf");
  return typeof member["type"] === "string"
    ? { ...outer, ...member, type: [member["type"], "null"] }
    : { ...outer, ...member };
};

const withOptionalReferences = (schema: JsonObject): JsonObject => {
  const { properties, required } = schema;
  if (!isJsonObject(properties) || !Arr.isArray(required)) {
    return schema;
  }
  const names: ReadonlyArray<unknown> = required;
  const kept = Arr.filter(
    names,
    (name) => typeof name !== "string" || !isNullableReference(properties[name]),
  );
  return kept.length === 0 ? Rec.remove(schema, "required") : { ...schema, required: kept };
};

/**
 * Writes `anyOf: [X, null]` as `type: [X, "null"]`, and a nullable reference
 * as an optional key. The Swift generator skips a property with a `null`
 * member, so the property is absent from the Swift type. That type then
 * refuses the complete answer as an unknown field.
 */
const nullableSchemas = (value: unknown): unknown => {
  if (Arr.isArray(value)) {
    return Arr.map(value, nullableSchemas);
  }
  return isJsonObject(value)
    ? Rec.map(withoutNullUnion(withOptionalReferences(value)), nullableSchemas)
    : value;
};

/**
 * Removes `additionalProperties: false` from the schemas of
 * `OPEN_DOCUMENT_SCHEMAS`. With that keyword the generated Swift types refuse
 * an unknown field, so one new field breaks each installed watch build.
 */
const openSchema = (name: string, schema: unknown): unknown =>
  OPEN_DOCUMENT_SCHEMAS.has(name) && isJsonObject(schema)
    ? Rec.remove(schema, "additionalProperties")
    : schema;

/** The OpenAPI document with component schemas that the Swift generator can read completely. */
export const swiftReadableDocument = (spec: JsonObject): JsonObject => {
  const components = spec["components"];
  if (!isJsonObject(components) || !isJsonObject(components["schemas"])) {
    return spec;
  }
  const schemas = Rec.map(components["schemas"], (schema, name) =>
    nullableSchemas(openSchema(name, schema)),
  );
  return { ...spec, components: { ...components, schemas } };
};
