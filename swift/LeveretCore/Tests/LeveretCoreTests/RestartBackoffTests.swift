import LeveretCore
import Testing

@Suite struct RestartBackoffTests {
    @Test func waitsDoubleUntilTheCapOfFifteenSeconds() {
        var backoff = RestartBackoff()
        let waits = (0..<6).map { _ in backoff.failed() }
        #expect(waits == [1, 2, 4, 8, 15, 15])
        #expect(backoff.failures == 6)
    }

    @Test func aSuccessResetsTheWaitToOneSecond() {
        var backoff = RestartBackoff()
        _ = backoff.failed()
        _ = backoff.failed()
        backoff.succeeded()
        #expect(backoff.failures == 0)
        #expect(backoff.failed() == 1)
    }
}
