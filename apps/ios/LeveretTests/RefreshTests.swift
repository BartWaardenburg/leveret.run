import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The refresh by a pull, by the return to the front, and the time of the last contact.
@MainActor
@Suite struct RefreshTests {
    @Test func theEndOfAPullDoesNotStopTheRefresh() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.accounts["a"]?.runs.append(Sample.run(id: "new", title: "New loop"))
            server.hold("GET /runs")
            let pull = Task { await model.refresh() }
            try await server.holding("GET /runs")
            pull.cancel()
            server.release("GET /runs")
            await pull.value
            guard case .synced = model.sync else { return #expect(Bool(false), "The state is \(model.sync)") }
            #expect(model.runs.count == 2)
        }
    }

    @Test func aStoppedRequestIsNoLostConnection() {
        #expect(PhoneAPIError(withoutAnswer: URLError(.cancelled)) == .cancelled)
        #expect(PhoneAPIError(withoutAnswer: CancellationError()) == .cancelled)
        #expect(PhoneAPIError(withoutAnswer: URLError(.notConnectedToInternet)) != .cancelled)
    }

    @Test func theAppReadsNewDataAtTheFrontOneTimePer30Seconds() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let reads = server.count("GET /runs")
            model.becameActive()
            try await Task.sleep(for: .milliseconds(100))
            #expect(server.count("GET /runs") == reads)

            phone.clock.advance(31)
            server.accounts["a"]?.runs.append(Sample.run(id: "new", title: "New loop"))
            server.hold("GET /runs")
            model.becameActive()
            model.becameActive()
            try await server.holding("GET /runs")
            // The screens keep their data until the answer arrives.
            #expect(model.runs.map(\.displayTitle) == ["Alpha loop"])
            server.release("GET /runs")
            try await eventually("the new run") { model.runs.count == 2 }
            #expect(server.count("GET /runs") == reads + 1)
        }
    }

    @Test func theTimeOfTheLastContactFollowsASavedChange() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            phone.clock.advance(600)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run))
            #expect(model.sync == .synced(phone.clock.now))
        }
    }

    @Test func anOpenFormShowsItsOwnError() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let form = UUID()
            model.formOpened(form)
            server.isOffline = true
            #expect(await model.addShoe(brand: "Test", model: "One", limitKm: nil) == false)
            #expect(model.errorMessage != nil && model.openForms == [form])
            // The runner saw the error in the form, so no alert follows it.
            model.formClosed(form)
            #expect(model.errorMessage == nil && model.openForms.isEmpty)
        }
    }
}
