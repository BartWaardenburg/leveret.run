import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The phone without an account, and the demo that the runner chooses.
@MainActor
@Suite struct SignedOutTests {
    @Test func aFirstStartHasNoRunsUntilTheRunnerChoosesTheDemo() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await model.start()
            #expect(model.mode == .signedOut && model.runs.isEmpty && model.schedule == nil && model.watch == nil)
            #expect(phone.snapshots.load() == nil)

            model.startDemo()
            #expect(model.mode == .demo && !model.runs.isEmpty)
            model.leaveDemo()
            #expect(model.mode == .signedOut && model.runs.isEmpty && model.schedule == nil && model.watch == nil)
            try await eventually("no widget values") { phone.snapshots.load() == nil }
        }
    }

    @Test func theDemoNeverTakesThePlaceOfAnAccount() async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            phone.model.startDemo()
            phone.model.leaveDemo()
            #expect(phone.model.mode == .live && phone.model.runs.map(\.displayTitle) == ["Alpha loop"])
        }
    }
}
