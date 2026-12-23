import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The fitness, the fatigue and the form of today, after days without a run.
@MainActor
@Suite struct RestDayTests {
    /// A phone on 22 December whose newest run is 5 days old. That day ends with fitness 40 and fatigue 50.
    private func withRestDays(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.fitnessDay = "2026-12-17"
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    @Test func theSeriesEndsToday() async throws {
        try await withRestDays { phone, _ in
            let last = try #require(phone.model.fitnessSeries?.last)
            #expect(last.date == Sample.today && last.load == 0)
            #expect(abs(last.fitness - 40 * exp(-5.0 / 42)) < 1e-9 && abs(last.fatigue - 50 * exp(-5.0 / 7)) < 1e-9)
            #expect(abs(last.form - (last.fitness - last.fatigue)) < 1e-9)
        }
    }

    @Test func theWidgetHasTheFormOfToday() async throws {
        try await withRestDays { phone, _ in
            let last = try #require(phone.model.fitnessSeries?.last)
            let snapshot = SharedSnapshotPublisher.snapshot(from: phone.model, now: Sample.now)
            #expect(snapshot.fitness?.formDate == Sample.today && snapshot.fitness?.form == last.form)
            #expect(snapshot.fitness?.fitness == last.fitness && snapshot.fitness?.fatigue == last.fatigue)
            #expect(WidgetContent.fitness(snapshot: snapshot, today: Sample.today)?.form.value == "+11")
        }
    }

    @Test func theLoadOfAWeekWithoutABudgetComesFromTheFitnessOfToday() async throws {
        try await withRestDays { phone, _ in
            // Fitness 35.5 on 7 days, to the nearest 10.
            #expect(phone.model.weekSummary(containing: Sample.today).loadBudget == 250)
        }
    }
}
