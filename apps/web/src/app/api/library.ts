/** The map, shoe, route and stretch queries of Leveret. */
import { MapManifest } from "@leveret/contract/Maps";
import { RouteListDocument } from "@leveret/contract/Routes";
import { RouterStatus } from "@leveret/contract/Routing";
import { ShoeListDocument } from "@leveret/contract/Shoes";
import { StretchListDocument } from "@leveret/contract/Stretches";
import * as Arr from "effect/Array";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { LIST_ORDER, withKeptItems } from "../keptItems.ts";
import {
  ApiUnavailable,
  LeveretClient,
  ReadError,
  RoutesTag,
  RunsTag,
  SessionTag,
  ShoesTag,
  shownValue,
  StretchesTag,
  UserArgs,
  userRead,
  withAnswerLimit,
} from "./client.ts";

/**
 * The map tiles that the API serves. The manifest is public, so a page reads
 * it without a session, and it changes only when an operator uploads a new
 * archive.
 */
export class GetMapManifest extends Query.Service<GetMapManifest>()("leveret/GetMapManifest", {
  success: MapManifest,
  error: ApiUnavailable,
  staleTime: "5 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        client.map.manifest().pipe(
          withAnswerLimit(),
          Effect.mapError(() => new ApiUnavailable()),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The shoes of the user, retired shoes included. */
export class ListShoes extends Query.Service<ListShoes>()("leveret/ListShoes", {
  args: UserArgs,
  success: ShoeListDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [ShoesTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.shoes.list();
          const earlier = shownValue(yield* ListShoes.peek({ userId }));
          return {
            ...document,
            shoes: withKeptItems(
              document.shoes,
              document.unreadableIds,
              earlier?.shoes,
              LIST_ORDER.shoes,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The saved routes of the user, with the average speed of the recent runs. */
export class ListRoutes extends Query.Service<ListRoutes>()("leveret/ListRoutes", {
  args: UserArgs,
  success: RouteListDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [RoutesTag, RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.routes.list();
          const earlier = shownValue(yield* ListRoutes.peek({ userId }));
          return {
            ...document,
            routes: withKeptItems(
              document.routes,
              document.unreadableIds,
              earlier?.routes,
              LIST_ORDER.newestChange,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The state of the routing service: ready, starting, down, or not set up.
 * The route builder reads it when it opens.
 */
export class GetRouterStatus extends Query.Service<GetRouterStatus>()("leveret/GetRouterStatus", {
  args: UserArgs,
  success: RouterStatus,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.routes.router().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The time between two reads while the server searches runs for attempts, and after a failed read. */
const SEARCH_READ = { next: "5 seconds", afterFailure: "15 seconds" } as const;

/** Reads the stretches again while the search for the attempts of one is not complete. */
const searchInterval = (
  result: AsyncResult.AsyncResult<StretchListDocument, unknown>,
): Duration.Input | undefined =>
  Arr.some(shownValue(result)?.stretches ?? [], ({ matching }) => matching === "pending")
    ? AsyncResult.isSuccess(result)
      ? SEARCH_READ.next
      : SEARCH_READ.afterFailure
    : undefined;

/** The Personal Stretches of the user with their attempts. */
export class ListStretches extends Query.Service<ListStretches>()("leveret/ListStretches", {
  args: UserArgs,
  success: StretchListDocument,
  error: ReadError,
  staleTime: "1 minute",
  // A change of a run changes its attempts.
  tags: [StretchesTag, RunsTag, SessionTag],
  refetchInterval: searchInterval,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.stretches.list();
          const earlier = shownValue(yield* ListStretches.peek({ userId }));
          return {
            ...document,
            stretches: withKeptItems(
              document.stretches,
              document.unreadableIds,
              earlier?.stretches,
              LIST_ORDER.newestChange,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}
