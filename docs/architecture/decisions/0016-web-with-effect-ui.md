# 0016: The web application uses Effect UI

Status: decided by the owner, 2026-12-15. This record changes the web part of 0001 and 0013.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The first design took TanStack Start and React from isagentready. After 0015 the web application is the side client: the review on a large screen and the route builder. The owner looked at Effect UI, Rune, GPUI and NitroUI.

Facts:

| Fact                                                                                                                                     | Source                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Effect UI is a frontend library on Effect and the Elm Architecture. Each component has a model, messages, an update function and a view. | Verified, <https://ui.effect.website>                         |
| It is in the `effect` package from version 4.2.0. isagentready pins that version.                                                        | Verified, same page and `pnpm-workspace.yaml` of isagentready |
| It renders through a host: the browser host writes DOM nodes, the server host writes HTML, the test host builds a tree in memory.        | Verified                                                      |
| A Vite plugin renders pages on the server and prerenders static routes.                                                                  | Verified                                                      |
| It can mount into a DOM node, define a custom element and use a web component.                                                           | Verified                                                      |
| Its status is "public preview" and "still experimental".                                                                                 | Verified                                                      |
| It does not run on watchOS. Its native host renders React Native views.                                                                  | Verified for the native host; no watchOS source was found     |
| Rune, GPUI and NitroUI do not run on watchOS.                                                                                            | No source was found for any of them                           |

## Choice

The web application uses Effect UI, not TanStack Start with React.

- `apps/web` is an Effect UI application with the server host on a Worker.
- `packages/ui` holds Effect UI components and the tokens of 0013. It has no React.
- The chart geometry of 0013 stays a pure module. An Effect UI view draws its SVG.
- MapLibre GL JS sits in a custom element. The component sends its state to the element and gets map events back as messages.
- The phone and the watch stay SwiftUI (0015). Effect UI has no part there.
- Each page answer has a content security policy, refuses frames and has `cache-control: private, no-store` (`apps/web/src/app/pageHeaders.ts`). A new source of a script, a style, a font or an image needs a change of that policy.
- The API Worker and the web Worker refuse a request body above the limit of its path (`packages/contract/src/BodyLimit.ts`) with 413.

## No Storybook

The owner decided that Leveret has no Storybook. Storybook is a React tool, and `packages/ui` has no React.

- A component test renders each state of a component through the test host and checks the tree.
- One gallery route in the web application shows each component in each state. It exists in development and in preview stages only.
- The screenshot comparison of 0013 reads the gallery route.
- The property lane of isagentready (Bombadil) reads a page, so it stays usable.

## Why

- One language and one library family on the server and the web: the schemas of `packages/contract` and the errors of the API reach the views without a second model.
- Each state change is one pure function, and the test host needs no browser. This fits the way the rest of the stack has its tests.
- The web application is small after 0015, so a young library has a small blast radius.
- The rule "no Effect in the browser bundle" of isagentready does not apply to Leveret any more.

## Risks

- The library is experimental. Its API can change with each Effect release.
- No component library exists for it. Leveret writes each component.
- The map and the charts are the hard parts, and no proof exists for them in Effect UI.
- The bundle holds the Effect runtime. The client bundle of the first page is 440 KB, 149 KB with gzip and 130 KB with Brotli (measured, 2026-12-15). Before minification, Effect UI is about one half of the code, the Effect core and Schema about one third, and the HTTP API client about one sixth (measured).
- No component workshop exists: the owner decided that Leveret has no Storybook (see below).

## Rejected

| Option                    | Reason                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TanStack Start with React | The owner chose Effect UI. A move back needs a new decision.                                                                                                                          |
| Rune                      | A Rust toolkit with its own renderer. The official Effect adapter was declined (verified, <https://github.com/Effect-TS/ui/issues/518>). No gain on the web, and no use on the watch. |
| GPUI                      | iOS is experimental, and it owns the application, so it cannot sit in a native screen (inferred, <https://github.com/getroundhouse/roundhouse/issues/17>).                            |
| NitroUI                   | React for the phone, version 0.2.0. The phone is SwiftUI by 0015, because HealthKit, the watch link and the shared Swift packages are there.                                          |

## Reversal

Easy now, because no web screen exists. Hard after several screens exist: a move to React is a rewrite of each view. The pure parts (contract, models, chart geometry) do not change.

## No spike

The owner decided to use Effect UI with no spike before it. Slice 1 builds the first web screens in it.

The review page of slice 1 is the first proof of the hard parts. The build work records these points there:

- The page renders on the server in local workerd and hydrates with no error.
- The map takes a new route from the component state and sends a click back as a message.
- A test changes the state through the test host and checks the SVG of the chart, with no browser.
- The bundle size.

A move to TanStack Start with React needs a new decision of the owner.
