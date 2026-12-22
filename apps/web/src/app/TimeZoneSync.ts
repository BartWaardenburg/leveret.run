/**
 * Sends the time zone of the browser to the settings, because the server and
 * each page find the day of the runner with it. The App mounts it for the
 * signed-in user, so it sends one time per session. A failure changes
 * nothing: the next session sends it again.
 */
import { SettingsDocument } from "@leveret/contract/Settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { DeviceTimeZone } from "./days.ts";
import {
  GetSettings,
  LeveretClient,
  RunsTag,
  ScheduleTag,
  SettingsTag,
  shownSettings,
  userQueryArgs,
} from "./leveret.ts";
import { Writer } from "./pageUser.ts";
import { send, writerOf } from "./write.ts";

class SendTimeZone extends Command.Service<SendTimeZone>()("leveret/SendTimeZone", {
  args: { writer: Writer, timeZone: Schema.String },
  success: Schema.NullOr(SettingsDocument),
  mode: "queue",
  invalidates: () => [SettingsTag, ScheduleTag, RunsTag],
  writes: (document, { writer: { userId } }) =>
    document === null ? [] : [GetSettings.set({ userId }, document)],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, timeZone }) =>
        send(writer, client.settings.update({ payload: { timeZone } }), {
          stored: (document) => document,
          refused: () => null,
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

const ZoneMessage = UiSchema.TaggedEnum({ ReadZone: { device: Schema.String } });

export const TimeZoneSync = Html.component({
  name: "TimeZoneSync",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ read: Schema.Boolean }),
  message: ZoneMessage,
  queries: { settings: { query: GetSettings, args: userQueryArgs } },
})
  .make({
    init: () => ({ read: false }),
    update: {
      ReadZone: ($, { device }) => {
        const next = $.set({ read: true });
        return shownSettings($.queries.settings)?.timeZone === device
          ? next
          : next.run(
              SendTimeZone.make({ writer: writerOf($.props.userId), timeZone: device }).pipe(
                Command.asNoop,
              ),
            );
      },
    },
    subscriptions: ({ model, queries }) => [
      !model.read &&
        AsyncResult.isSuccess(queries.settings) &&
        Subscription.make(
          "time-zone",
          Stream.fromEffect(
            Effect.map(DeviceTimeZone, (device) => ZoneMessage.ReadZone({ device })),
          ),
        ),
    ],
    view: (h) => h.span.attr("hidden", ""),
  })
  .pipe(Component.provide(Layer.mergeAll(GetSettings.layer, SendTimeZone.layer)));
