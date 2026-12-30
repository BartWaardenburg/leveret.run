/** The requests of the route builder: the snap of a draft, and the saves of the drawn route. */
import { CreateRouteRequest, SavedRoute } from "@leveret/contract/Routes";
import { SnapRouteRequest } from "@leveret/contract/Routing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { LeveretClient, RoutesTag } from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { attemptOf, send } from "../../write.ts";
import { BuilderMessage } from "./builderState.ts";
import { isEarlierSave, isRename, RouteContent } from "./routeSave.ts";

/** The wait after the last change of the draft before the snap request. */
const SNAP_DELAY = "250 millis";

/** A save of the drawn route. */
export const RouteAttempt = attemptOf(CreateRouteRequest);

/** Waits `SNAP_DELAY`, then says that the request with `seq` is due. */
export const WaitForSnap = Command.make(
  "leveret/WaitForSnap",
  { args: { seq: Schema.Int } },
  ({ seq }) => Effect.sleep(SNAP_DELAY).pipe(Effect.as(BuilderMessage.SnapDue({ seq }))),
);

/** Sends the waypoints of a draft to `POST /routes/snap`. */
export class SnapRoute extends Command.Service<SnapRoute>()("leveret/SnapRoute", {
  args: { writer: Writer, seq: Schema.Int, request: SnapRouteRequest },
  success: BuilderMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, seq, request }) =>
        send(writer, client.routes.snap({ payload: request }), {
          stored: (route) => BuilderMessage.Snapped({ seq, route }),
          refused: (reason) => BuilderMessage.SnapFailed({ seq, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Saves the drawn route with `POST /routes`. */
export class SaveDrawnRoute extends Command.Service<SaveDrawnRoute>()("leveret/SaveDrawnRoute", {
  args: { writer: Writer, attempt: RouteAttempt },
  success: BuilderMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, attempt: { id, content } }) =>
        send(writer, client.routes.create({ payload: { ...content, id } }), {
          stored: ({ route }) => BuilderMessage.Saved({ route }),
          refused: (reason) => BuilderMessage.SaveFailed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Saves a saved route with `PATCH /routes/:routeId`, from the version that the
 * builder started from. An earlier save without an answer can have made a
 * newer version, so a conflict first reads the route again. The save then goes
 * on top of the version of an earlier save, and on top of a rename, whose name
 * it keeps. Another version of another device stays.
 */
export class UpdateDrawnRoute extends Command.Service<UpdateDrawnRoute>()(
  "leveret/UpdateDrawnRoute",
  {
    args: {
      writer: Writer,
      /** The version that the builder started from. */
      route: SavedRoute,
      content: RouteContent,
      /** The earlier saves without an answer. */
      unanswered: Schema.Array(RouteContent),
    },
    success: BuilderMessage,
    invalidates: () => [RoutesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, route: base, content, unanswered }) => {
        const saveFrom = ({ changeSeq }: SavedRoute, name = content.name) =>
          Effect.map(
            client.routes.update({
              params: { routeId: base.id },
              payload: { ...content, name, baseChangeSeq: changeSeq },
            }),
            ({ route }) => BuilderMessage.Saved({ route }),
          );
        const saveAgain = Effect.gen(function* () {
          const { routes } = yield* client.routes.list();
          const found = Arr.findFirst(routes, ({ id }) => id === base.id);
          if (Option.isNone(found)) {
            return BuilderMessage.LostRoute();
          }
          const newer = found.value;
          if (isEarlierSave(newer, unanswered)) {
            return yield* saveFrom(newer);
          }
          return isRename({ route: base, unanswered }, content.name, newer)
            ? yield* saveFrom(newer, newer.name)
            : BuilderMessage.SaveConflicted({ newer });
        });
        return send(
          writer,
          saveFrom(base).pipe(
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
          ),
          {
            stored: (message) => message,
            missing: () => BuilderMessage.LostRoute(),
            refused: (reason) => BuilderMessage.SaveFailed({ reason }),
          },
        );
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}
