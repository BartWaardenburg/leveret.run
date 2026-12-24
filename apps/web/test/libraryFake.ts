/**
 * An API that keeps routes, shoes, stretches, tokens, the settings and one
 * run, with the write rules of the server: a repeat of a create with the same
 * identifier gives the stored item, other content under that identifier gives
 * 409, a repeat of a token gives 409, and an edit from an old change number
 * gives 409. A test changes the items as another device does.
 */
import { CreateMcpTokenRequest, type McpToken } from "@leveret/contract/Mcp";
import { CreateRouteRequest, type SavedRoute, UpdateRouteRequest } from "@leveret/contract/Routes";
import { type RunSummary, UpdateRunRequest } from "@leveret/contract/Runs";
import { UpdateSettingsRequest, UserSettings } from "@leveret/contract/Settings";
import { CreateShoeRequest, type Shoe } from "@leveret/contract/Shoes";
import {
  CreateStretchRequest,
  type PersonalStretch,
  UpdateStretchRequest,
} from "@leveret/contract/Stretches";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  type Answer,
  pending,
  prepareRoutes,
  type Received,
  runDetail,
  sampleRoute,
  sampleRun,
  sampleSettings,
  sampleShoe,
} from "./apiFake.ts";

/** `next` tells what happens to the next write: an answer, nothing, or a stored write without an answer. */
export interface LibraryServer {
  routes: ReadonlyArray<SavedRoute>;
  shoes: ReadonlyArray<Shoe>;
  stretches: ReadonlyArray<PersonalStretch>;
  tokens: ReadonlyArray<McpToken>;
  settings: UserSettings;
  run: RunSummary;
  /** Tells if the lists give what the server holds, or what it held at the start. */
  fresh: boolean;
  /** The milliseconds before the routes, the stretches, the settings and the run arrive. */
  readDelay: number;
  /** The milliseconds before the answer of a write arrives. */
  writeDelay: number;
  next: "answers" | "never arrives" | "stores in silence";
  readonly answers: Readonly<Record<string, Answer | ReadonlyArray<Answer> | Handler>>;
}

/** The time that the server gives to an archived stretch. */
const ARCHIVED_AT = 1_797_000_000_000;

type Handler = (request: Received) => Answer;

const ok = (body: Readonly<Record<string, unknown>>): Answer => ({
  status: 200,
  body: { version: 1, ...body },
});

const conflict: Answer = {
  status: 409,
  body: { _tag: "@leveret/contract/ConflictError", message: "The item changed." },
};

const decode = <A, I>(schema: Schema.Codec<A, I>, body: string): A =>
  Effect.runSync(Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(schema))(body)));

/** Tells if a stored item has each value of a request. */
const holds = (stored: object, request: object): boolean => {
  const values: Readonly<Record<string, unknown>> = { ...stored };
  return Arr.every(Rec.toEntries({ ...request }), ([key, value]) =>
    Equal.equals(values[key] ?? null, value ?? null),
  );
};

const missing: Answer = {
  status: 404,
  body: { _tag: "@leveret/contract/NotFoundError", message: "The item does not exist." },
};

/** The last part of the path of a request: the identifier of the item. */
const itemId = ({ url }: Received): string =>
  Option.getOrElse(Arr.last(Str.split("/")(new URL(url).pathname)), () => "");

/** The next change number of a list. */
const nextChange = (items: ReadonlyArray<{ readonly changeSeq: number }>): number =>
  Arr.reduce(items, 0, (high, { changeSeq }) => Math.max(high, changeSeq)) + 1;

/** The answer of an edit: the item that already has the values, a conflict, or the changed item. */
const edited = <A extends { readonly id: string; readonly changeSeq: number }>(
  items: ReadonlyArray<A>,
  id: string,
  values: { readonly [K in keyof A]?: A[K] | undefined },
  baseChangeSeq: number | undefined,
): { readonly items: ReadonlyArray<A>; readonly item: A } | Answer =>
  Option.match(
    Arr.findFirst(items, (item) => item.id === id),
    {
      onNone: () => missing,
      onSome: (stored) => {
        if (holds(stored, values)) {
          return { items, item: stored };
        }
        if (baseChangeSeq !== undefined && baseChangeSeq !== stored.changeSeq) {
          return conflict;
        }
        const item = { ...stored, ...values, changeSeq: nextChange(items) };
        return { items: Arr.map(items, (other) => (other.id === id ? item : other)), item };
      },
    },
  );

/** The answer of a create: the stored item again, a conflict, or the new item. */
const created = <A extends { readonly id: string }>(
  items: ReadonlyArray<A>,
  item: A,
  request: object,
): { readonly items: ReadonlyArray<A>; readonly item: A } | null =>
  Option.match(
    Arr.findFirst(items, ({ id }) => id === item.id),
    {
      onNone: () => ({ items: [...items, item], item }),
      onSome: (stored) => (holds(stored, request) ? { items, item: stored } : null),
    },
  );

/** The stored route of a create. `id` is for a request without one. */
const newRoute = ({ preference, ...values }: CreateRouteRequest, id: string): SavedRoute => ({
  ...sampleRoute,
  ...values,
  id: values.id ?? id,
  controlPoints: values.controlPoints ?? [],
  surfaceBreakdown: values.surfaceBreakdown ?? [],
  waytypeBreakdown: values.waytypeBreakdown ?? [],
  watchPolyline: values.watchPolyline ?? "",
  elevationGainM: values.elevationGainM ?? null,
  elevation: values.elevation ?? null,
  ...(preference === undefined ? {} : { preference }),
});

export const libraryServer = (): LibraryServer => {
  let made = 0;
  const write = (store: () => Answer): Answer => {
    const { next } = server;
    server.next = "answers";
    if (next === "never arrives") {
      return pending;
    }
    const answer = store();
    return next === "stores in silence" || answer === pending
      ? pending
      : { ...answer, delay: server.writeDelay };
  };
  const server: LibraryServer = {
    routes: [],
    shoes: [],
    stretches: [],
    tokens: [],
    settings: sampleSettings,
    run: { ...sampleRun, title: "Morning run" },
    fresh: true,
    readDelay: 0,
    writeDelay: 0,
    next: "answers",
    answers: {
      ...prepareRoutes,
      "GET /routes": () => ({
        ...ok({ routes: server.fresh ? server.routes : [] }),
        delay: server.readDelay,
      }),
      "POST /routes": ({ body }) =>
        write(() => {
          const request = decode(CreateRouteRequest, body);
          const next = created(server.routes, newRoute(request, `server-${(made += 1)}`), request);
          if (next === null) {
            return conflict;
          }
          server.routes = next.items;
          return ok({ route: next.item });
        }),
      "PATCH /routes/*": (received) =>
        write(() => {
          const { name, drawing, baseChangeSeq } = decode(UpdateRouteRequest, received.body);
          const next = edited(
            server.routes,
            itemId(received),
            {
              ...(name === undefined ? {} : { name }),
              ...(drawing === undefined
                ? {}
                : {
                    distanceM: drawing.distanceM,
                    elevationGainM: drawing.elevationGainM ?? null,
                    shape: drawing.shape,
                    polyline: drawing.polyline,
                    controlPoints: drawing.controlPoints,
                    watchPolyline: drawing.watchPolyline ?? "",
                    elevation: drawing.elevation ?? null,
                    preference: drawing.preference ?? "pedestrian",
                  }),
            },
            baseChangeSeq,
          );
          if ("status" in next) {
            return next;
          }
          server.routes = next.items;
          return ok({ route: next.item });
        }),
      "GET /shoes": () => ok({ shoes: server.fresh ? server.shoes : [] }),
      "POST /shoes": ({ body }) =>
        write(() => {
          const request = decode(CreateShoeRequest, body);
          const next = created(
            server.shoes,
            {
              ...sampleShoe,
              id: request.id ?? `server-${(made += 1)}`,
              brand: request.brand,
              model: request.model,
              customName: request.customName ?? null,
              startingKm: request.startingKm ?? 0,
              limitKm: request.limitKm ?? null,
              defaultFamilies: request.defaultFamilies ?? [],
              loggedKm: 0,
            },
            request,
          );
          if (next === null) {
            return conflict;
          }
          server.shoes = next.items;
          return ok({ shoe: next.item });
        }),
      "GET /stretches": () => ({
        ...ok({ stretches: server.fresh ? server.stretches : [] }),
        delay: server.readDelay,
      }),
      "POST /stretches": ({ body }) =>
        write(() => {
          const request = decode(CreateStretchRequest, body);
          const { attempts: _attempts, ...values } = request;
          const next = created(
            server.stretches,
            {
              ...values,
              id: request.id ?? `server-${(made += 1)}`,
              routeId: request.routeId ?? null,
              attempts: [],
              changeSeq: 1,
            },
            values,
          );
          if (next === null) {
            return conflict;
          }
          server.stretches = next.items;
          return ok({ stretch: next.item });
        }),
      "PATCH /stretches/*": (received) =>
        write(() => {
          const { archived, name, baseChangeSeq } = decode(UpdateStretchRequest, received.body);
          const values = {
            ...(name === undefined ? {} : { name }),
            ...(archived === undefined ? {} : { archivedAt: archived ? ARCHIVED_AT : undefined }),
          };
          const next = edited(server.stretches, itemId(received), values, baseChangeSeq);
          if ("status" in next) {
            return next;
          }
          server.stretches = next.items;
          return ok({ stretch: next.item });
        }),
      "DELETE /stretches/*": (received) =>
        write(() => {
          const id = itemId(received);
          const base = new URLSearchParams(received.query).get("baseChangeSeq");
          const stored = Arr.findFirst(server.stretches, (stretch) => stretch.id === id);
          if (Option.isNone(stored)) {
            return missing;
          }
          if (base !== null && Number(base) !== stored.value.changeSeq) {
            return conflict;
          }
          server.stretches = Arr.filter(server.stretches, (stretch) => stretch.id !== id);
          return ok({ deletedStretchId: id, changeSeq: nextChange(server.stretches) });
        }),
      "GET /account/mcp-tokens": () => ok({ tokens: server.tokens, audit: [] }),
      "POST /account/mcp-tokens": ({ body }) =>
        write(() => {
          const {
            id = `server-${(made += 1)}`,
            label,
            scopes,
          } = decode(CreateMcpTokenRequest, body);
          if (Arr.some(server.tokens, (token) => token.id === id)) {
            return conflict;
          }
          const token: McpToken = {
            id,
            label,
            prefix: "lvr_mcp_0123",
            scopes: scopes ?? ["read_runs"],
            createdAt: 1,
            lastUsedAt: null,
            revokedAt: null,
          };
          server.tokens = [...server.tokens, token];
          return ok({ token, plaintext: "lvr_mcp_0123456789abcdef0123456789abcdef" });
        }),
      "GET /settings": () => ({ ...ok({ settings: server.settings }), delay: server.readDelay }),
      "PATCH /settings": ({ body }) =>
        write(() => {
          const { baseChangeSeq, ...patch } = decode(UpdateSettingsRequest, body);
          if (holds(server.settings, patch)) {
            return ok({ settings: server.settings });
          }
          if (baseChangeSeq !== undefined && baseChangeSeq !== server.settings.changeSeq) {
            return conflict;
          }
          const next = { ...server.settings, ...patch, changeSeq: server.settings.changeSeq + 1 };
          server.settings = Effect.runSync(
            Effect.orDie(Schema.decodeUnknownEffect(UserSettings)(next)),
          );
          return ok({ settings: server.settings });
        }),
      "GET /runs": () => ok({ runs: [server.run] }),
      [`GET /runs/${sampleRun.id}`]: () => ({
        status: 200,
        body: { ...runDetail, run: server.run },
        delay: server.readDelay,
      }),
      [`PATCH /runs/${sampleRun.id}`]: ({ body }) =>
        write(() => {
          const { baseChangeSeq, title, isRace, raceMark } = decode(UpdateRunRequest, body);
          if (baseChangeSeq !== undefined && baseChangeSeq !== server.run.changeSeq) {
            return conflict;
          }
          server.run = {
            ...server.run,
            ...(title === undefined || title === null ? {} : { title }),
            ...(isRace === undefined ? {} : { isRace, raceMark: "chosen" as const }),
            ...(raceMark === undefined ? {} : { isRace: false, raceMark }),
            changeSeq: server.run.changeSeq + 1,
          };
          return ok({ run: server.run });
        }),
    },
  };
  return server;
};
