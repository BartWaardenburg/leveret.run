/**
 * An API that keeps routes, shoes and one run, with the write rules of the
 * server: a repeat of a create with the same identifier gives the stored
 * item, other content under that identifier gives 409, and an edit of a run
 * from an old change number gives 409. A test changes the items as another
 * device does.
 */
import { CreateRouteRequest, type SavedRoute } from "@leveret/contract/Routes";
import { type RunSummary, UpdateRunRequest } from "@leveret/contract/Runs";
import { CreateShoeRequest, type Shoe } from "@leveret/contract/Shoes";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Rec from "effect/Record";
import {
  type Answer,
  pending,
  prepareRoutes,
  type Received,
  runDetail,
  sampleRoute,
  sampleRun,
  sampleShoe,
} from "./apiFake.ts";

/** `next` tells what happens to the next write: an answer, nothing, or a stored write without an answer. */
export interface LibraryServer {
  routes: ReadonlyArray<SavedRoute>;
  shoes: ReadonlyArray<Shoe>;
  run: RunSummary;
  /** Tells if the lists give what the server holds, or what it held at the start. */
  fresh: boolean;
  next: "answers" | "never arrives" | "stores in silence";
  readonly answers: Readonly<Record<string, Answer | ReadonlyArray<Answer> | Handler>>;
}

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

/** Tells if a stored item has each value of a request. A route does not keep its preference. */
const holds = (stored: object, request: object): boolean => {
  const values: Readonly<Record<string, unknown>> = { ...stored };
  return Arr.every(
    Rec.toEntries({ ...request }),
    ([key, value]) => key === "preference" || Equal.equals(values[key] ?? null, value ?? null),
  );
};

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

export const libraryServer = (): LibraryServer => {
  let made = 0;
  const write = (store: () => Answer): Answer => {
    const { next } = server;
    server.next = "answers";
    if (next === "never arrives") {
      return pending;
    }
    const answer = store();
    return next === "stores in silence" ? pending : answer;
  };
  const server: LibraryServer = {
    routes: [],
    shoes: [],
    run: { ...sampleRun, title: "Morning run" },
    fresh: true,
    next: "answers",
    answers: {
      ...prepareRoutes,
      "GET /routes": () => ok({ routes: server.fresh ? server.routes : [] }),
      "POST /routes": ({ body }) =>
        write(() => {
          const request = decode(CreateRouteRequest, body);
          const { preference: _preference, ...values } = request;
          const next = created(
            server.routes,
            {
              ...sampleRoute,
              ...values,
              id: request.id ?? `server-${(made += 1)}`,
              controlPoints: request.controlPoints ?? [],
              surfaceBreakdown: request.surfaceBreakdown ?? [],
              waytypeBreakdown: request.waytypeBreakdown ?? [],
              watchPolyline: request.watchPolyline ?? "",
              elevation: request.elevation ?? null,
            },
            request,
          );
          if (next === null) {
            return conflict;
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
      "GET /runs": () => ok({ runs: [server.run] }),
      [`GET /runs/${sampleRun.id}`]: () => ({
        status: 200,
        body: { ...runDetail, run: server.run },
      }),
      [`PATCH /runs/${sampleRun.id}`]: ({ body }) =>
        write(() => {
          const { baseChangeSeq, title, isRace } = decode(UpdateRunRequest, body);
          if (baseChangeSeq !== undefined && baseChangeSeq !== server.run.changeSeq) {
            return conflict;
          }
          server.run = {
            ...server.run,
            ...(title === undefined || title === null ? {} : { title }),
            ...(isRace === undefined ? {} : { isRace }),
            changeSeq: server.run.changeSeq + 1,
          };
          return ok({ run: server.run });
        }),
    },
  };
  return server;
};
