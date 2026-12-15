# Leveret

Leveret is a training tool for runners. It covers three moments: before the run, during the run and after the run.

- Before the run: make a route, make or pick a workout, and combine them into a run. Set a goal.
- During the run: the Apple Watch shows the numbers, the workout step and the route.
- After the run: review the run with the workout laid over the charts, and compare it with earlier runs of the same kind.

Status: the rebuild starts here. This repository holds the product description, the design direction and the architecture. The application code comes next.

## Read first

- [PRODUCT.md](PRODUCT.md): what the product is.
- [DESIGN.md](DESIGN.md): the design direction.
- [docs/architecture/overview.md](docs/architecture/overview.md): the system on one page.
- [docs/architecture/plan.md](docs/architecture/plan.md): the build order.

## Stack

- Backend: TypeScript with Effect 4 on Cloudflare (Workers, Durable Objects, D1, R2), deployed with Alchemy.
- Web: Effect UI.
- Phone and watch: Swift and SwiftUI.

## License

The [Functional Source License 1.1](LICENSE.md), with Apache 2.0 as the future license. You can read the code, change it and run it for your own use. You cannot offer it as a hosted service that competes with Leveret.
