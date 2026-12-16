# Open questions for the owner

Status: 2026-12-15, after the grill. The owner decided each question of the first version of this document. The record is [grill-2026-12-15.md](grill-2026-12-15.md). The plan in [plan.md](plan.md) follows these decisions.

## Decided

| Question                           | Decision                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The recorder                    | Leveret records from the first field run. The Stryd watch application stops. The owner accepts that Stryd can stop to get new runs.                                                   |
| 2. The private endpoints of Stryd | Leveret does not use them. No code in the repository or in the deployed system calls them.                                                                                                                 |
| 3. The phone application           | SwiftUI screens from the first phone slice, with a local copy for reads with no connection ([0015](decisions/0015-phone-first.md)).                                                   |
| 4. Critical power                  | Leveret's own value sets the targets from the first run. The history import comes before the first watch run.                                                                         |
| 5. Strava                          | No Strava API in the first version.                                                                                                                                                   |
| 6 to 9. Costs                      | The owner has the Apple Developer Program and Workers Paid. Xcode Cloud and WeatherKit stay inside their included amounts.                                                            |
| 10. The old hosted services        | Remove them with no export, the tiles bucket too. The build thread does this in slice 0 and shows the list first.                                                                     |
| 11. The repository                 | The same repository, with a new history from one root commit. A private copy keeps the old history.                                                                                   |
| 12. Visibility and license         | Public, with the Functional Source License. The design direction is in git (`DESIGN.md`, `design/logo-final/`). The reference study and the private run data stay out. |
| 13 to 18. Items that wait          | The defaults stand: the Netherlands first; rules before a language model; no WorkoutKit export yet; haptics before spoken cues; no read of the private pod data yet.                  |
| Launch                             | The owner plans to sell hosted subscriptions. Paying users come after the owner uses the product on his own runs.                                                                     |

## What the subscription plan changes

The first version of the architecture assumed one runner with no launch decision. These points now have a date: before the first paying user.

| Point                 | Work before the first paying user                                                                                                                                     | Record                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Health data           | Explicit consent, a privacy statement, export and deletion, and an assessment of the risks. The household exemption of the GDPR ends with the second user (inferred). | [gaps.md](gaps.md)                        |
| The phone application | The main screens in SwiftUI.                                                                                                                                          | [0004](decisions/0004-native-clients.md)  |
| Billing               | A new part. In-app purchase rules of Apple apply to a subscription that the application sells (not researched).                                                       | none yet                                  |
| Map tiles             | The planet file in place of the Netherlands extract.                                                                                                                  | [0007](decisions/0007-maps-and-routes.md) |
| Routing               | A host for more countries than one container holds.                                                                                                                   | [0007](decisions/0007-maps-and-routes.md) |
| Critical power        | Each user needs a history import or a start value.                                                                                                                    | [0010](decisions/0010-models.md)          |
| Account recovery      | Sign in with Apple as the recovery method must be proved for a user who loses each passkey.                                                                           | [0009](decisions/0009-auth.md)            |

No free tier with a "non-commercial" rule is in the design. WeatherKit, PMTiles on R2 and Valhalla have no such rule.

## Still open

| Question                                                                                 | Owner                       | Recommendation                                                                                                      |
| ---------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Which version of the Functional Source License: the future Apache 2.0 or the future MIT? | Owner                       | The Apache 2.0 version, because it has a patent grant. Get a legal check before the first public commit.            |
| Does the repository accept outside contributions?                                        | Owner                       | Not at the start. A contribution needs an agreement that keeps the owner's right to sell and to change the license. |
| `PRODUCT.md` says that no launch decision exists.                                        | Owner and the design thread | Update it with the subscription plan.                                                                               |
| Billing: through the App Store, the web, or both?                                        | Owner                       | Decide at the start of the launch work.                                                                             |
| Is the GitHub repository private at this time?                                           | Build thread                | Check before slice 0. A hook blocked the check in this thread.                                                      |

## Decisions that this work took

These are reversible. The records hold the reasons.

- The backend and the web take the isagentready stack, without DaisyUI and without the translation package.
- Samples go to R2 as one object per run, not to D1 rows.
- The watch application is Swift, independent, with its own workout session.
- The server compiles each run. The watch holds no model.
- The recording is our own versioned format, not FIT.
- Valhalla runs in a Cloudflare Container first. A small server is the fallback.
- The watch map starts as the route line on a plain ground. The vector route pack comes later.
- The catalogue is data in the repository.
- Generation uses rules. Each generated workout passes one validation.
- No function depends on a push.
- Backup codes, Google sign-in and e-mail links do not return.
