import Foundation
import LeveretDevice
import Testing

@Test func fakeSourceReplaysTheSamplesInOrder() async {
    let start = Date(timeIntervalSince1970: 0)
    let recorded = [
        PowerSample(timestamp: start, watts: 250),
        PowerSample(timestamp: start.addingTimeInterval(1), watts: 262),
        PowerSample(timestamp: start.addingTimeInterval(2), watts: 248),
    ]
    let source: any PowerSource = FakePowerSource(recorded: recorded)

    var received: [PowerSample] = []
    for await sample in source.samples() {
        received.append(sample)
    }

    #expect(received == recorded)
}
