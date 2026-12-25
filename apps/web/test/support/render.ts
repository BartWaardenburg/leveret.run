import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpEffect from "effect/http/HttpEffect";
import { RenderBudget } from "../../src/app/pages.ts";
import { handleWebRequest } from "../../src/app/webRoutes.ts";

/**
 * The web handler for a test. The render may take `budget`, so the answer
 * does not depend on the speed of the machine.
 */
export const webHandler = (
  client: HttpClient.HttpClient,
  budget: Duration.Input = "30 seconds",
): ((request: Request) => Promise<Response>) =>
  HttpEffect.toWebHandler(Effect.provideService(handleWebRequest(client), RenderBudget, budget));
