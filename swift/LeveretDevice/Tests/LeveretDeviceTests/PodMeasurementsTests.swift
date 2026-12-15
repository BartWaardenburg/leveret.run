import Foundation
import LeveretDevice
import Testing

@Test func cyclingPowerReadsTheLittleEndianWatts() {
    // Flags 0x0000, power 0x0105 = 261 W.
    #expect(CyclingPowerMeasurement(data: Data([0x00, 0x00, 0x05, 0x01]))?.watts == 261)
}

@Test func cyclingPowerIgnoresTheOptionalFields() {
    // Flags 0x0020 (crank revolution data present), power 300 W, then six bytes of crank data.
    let data = Data([0x20, 0x00, 0x2C, 0x01, 0x10, 0x00, 0x00, 0x04, 0x00, 0x00])
    #expect(CyclingPowerMeasurement(data: data)?.watts == 300)
}

@Test func cyclingPowerIsSigned() {
    #expect(CyclingPowerMeasurement(data: Data([0x00, 0x00, 0xFF, 0xFF]))?.watts == -1)
}

@Test func cyclingPowerRejectsAShortPayload() {
    #expect(CyclingPowerMeasurement(data: Data([0x00, 0x00, 0x05])) == nil)
    #expect(CyclingPowerMeasurement(data: Data()) == nil)
}

@Test func runningSpeedAndCadenceReadsTheRequiredFields() throws {
    // Flags 0b100 (running), speed 0x0380 / 256 = 3.5 m/s, cadence 180.
    let measurement = try #require(RunningSpeedCadenceMeasurement(data: Data([0x04, 0x80, 0x03, 0xB4])))
    #expect(measurement.metersPerSecond == 3.5)
    #expect(measurement.cadence == 180)
    #expect(measurement.isRunning)
    #expect(measurement.strideLength == nil)
    #expect(measurement.totalDistance == nil)
}

@Test func runningSpeedAndCadenceReadsStrideAndDistance() throws {
    // Flags 0b011 (walking, stride, distance), stride 0x0078 = 1.2 m, distance 0x000003E8 = 100 m.
    let data = Data([0x03, 0x00, 0x02, 0x5A, 0x78, 0x00, 0xE8, 0x03, 0x00, 0x00])
    let measurement = try #require(RunningSpeedCadenceMeasurement(data: data))
    #expect(measurement.metersPerSecond == 2)
    #expect(measurement.cadence == 90)
    #expect(!measurement.isRunning)
    #expect(measurement.strideLength == 1.2)
    #expect(measurement.totalDistance == 100)
}

@Test func runningSpeedAndCadenceRejectsAPayloadShorterThanItsFlags() {
    #expect(RunningSpeedCadenceMeasurement(data: Data([0x02, 0x00, 0x02, 0x5A, 0xE8])) == nil)
    #expect(RunningSpeedCadenceMeasurement(data: Data([0x00, 0x00, 0x02])) == nil)
}
