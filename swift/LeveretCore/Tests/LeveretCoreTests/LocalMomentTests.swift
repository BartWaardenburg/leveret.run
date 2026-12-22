import Foundation
import LeveretCore
import Testing

@Test func theDayAndTheTimeOfARunStartUseOneTimeZone() throws {
    // 2027-01-03T23:30Z is Monday 4 January 00:30 in Amsterdam (UTC+1 in winter).
    let amsterdam = try #require(TimeZone(identifier: "Europe/Amsterdam"))
    let epochMs: Int64 = 1_799_019_000_000
    #expect(LocalMoment.start(epochMs: epochMs, timeZone: amsterdam) == "Mon 4 Jan at 00:30")
}

@Test func theStartInUtcKeepsTheUtcDay() throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    #expect(LocalMoment.start(epochMs: 1_799_019_000_000, timeZone: utc) == "Sun 3 Jan at 23:30")
}
