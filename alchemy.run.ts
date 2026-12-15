import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./apps/api/src/worker.ts";
import Web from "./apps/web/src/server.ts";

/**
 * Local state is the default, so a contributor needs no Cloudflare account.
 * Set `ALCHEMY_STATE=cloudflare` to keep the state on the account.
 */
const state =
  process.env.ALCHEMY_STATE === "cloudflare" ? Cloudflare.state() : Alchemy.localState();

export default Alchemy.Stack(
  "leveret",
  {
    providers: Cloudflare.providers(),
    state,
  },
  Effect.gen(function* () {
    const api = yield* Api;
    const web = yield* Web;
    return {
      apiUrl: api.url.as<string>(),
      webUrl: web.url.as<string>(),
    };
  }),
);
