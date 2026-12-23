import Foundation
import LeveretCore
import Testing

private func session(_ token: String, endedAtMs: Int64 = 1000) throws -> EndedWatchSessions.Session {
    .init(token: token, serverURL: try #require(URL(string: "https://api.example.test")), endedAtMs: endedAtMs)
}

@Test func anEndedSessionStaysUntilTheServerEndsIt() throws {
    var ended = EndedWatchSessions()
    ended.add(try session("first"))
    ended.add(try session("second"))
    ended.add(try session("first"))
    #expect(ended.sessions.map(\.token) == ["first", "second"])
    ended.remove(token: "first")
    #expect(ended.sessions.map(\.token) == ["second"])
    let stored = try JSONDecoder().decode(EndedWatchSessions.self, from: JSONEncoder().encode(ended))
    #expect(stored == ended)
    ended.remove(token: "second")
    #expect(ended.isEmpty)
}

@Test func aTokenGoesAwayWhenItsSessionIsOver() throws {
    let life = EndedWatchSessions.lifeMs
    var ended = EndedWatchSessions(sessions: [try session("old", endedAtMs: 0), try session("new", endedAtMs: 1)])
    ended.prune(nowMs: life, activeToken: nil)
    #expect(ended.sessions.map(\.token) == ["new"])
    // A clock that jumped back must not keep a token for years.
    var future = EndedWatchSessions(sessions: [try session("future", endedAtMs: 3 * life)])
    future.prune(nowMs: 0, activeToken: nil)
    #expect(future.isEmpty)
}

@Test func theLogoutNeverEndsThePairingInUse() throws {
    var ended = EndedWatchSessions(sessions: [try session("active"), try session("old")])
    ended.prune(nowMs: 2000, activeToken: "active")
    #expect(ended.sessions.map(\.token) == ["old"])
}
