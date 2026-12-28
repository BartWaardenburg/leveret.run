/** Moves between pages, as a click on a link does. */
import * as Effect from "effect/Effect";
import { Router } from "effect/ui";
import { TestHost } from "effect/ui/testing";

/** Opens an address and waits until its page shows. */
export const goToPage = (
  href: string,
): Effect.Effect<
  void,
  Effect.Error<typeof TestHost.settle>,
  Router.Router | Effect.Services<typeof TestHost.settle>
> =>
  Effect.gen(function* () {
    const router = yield* Router.Router;
    yield* router.navigate(href);
    yield* TestHost.settle;
  });
