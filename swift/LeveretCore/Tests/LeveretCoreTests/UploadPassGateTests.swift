import Foundation
import LeveretCore
import Testing

private let start = Date(timeIntervalSince1970: 1_797_408_000)

@Test func aRequestDuringAPassGivesOneMorePass() {
    var gate = UploadPassGate()
    let requests = (0..<3).map { _ in gate.requestPass(at: start) }
    #expect(requests == [true, false, false])
    let ends = (0..<2).map { _ in gate.passEnded(at: start) }
    #expect(ends == [true, false])
    let next = gate.requestPass(at: start)
    #expect(next)
}

/// The second request comes before the server answers 429 to the first pass. It must not send a recording in the wait.
@Test func aRequestFromBeforeTheLimitStartsNoPassDuringTheLimit() {
    var gate = UploadPassGate()
    let requests = (0..<2).map { _ in gate.requestPass(at: start) }
    #expect(requests == [true, false])
    gate.limit(until: start.addingTimeInterval(60))
    let runsAgain = gate.passEnded(at: start.addingTimeInterval(1))
    #expect(!runsAgain)
    let later = [59.0, 60].map { gate.requestPass(at: start.addingTimeInterval($0)) }
    #expect(later == [false, true])
}
