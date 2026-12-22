import Foundation
import LeveretCore
import Testing

private let curveTicks: [Double] = [5, 30, 60, 180, 300, 600, 1200, 3600]
private let curveTexts = ["5s", "30s", "1m", "3m", "5m", "10m", "20m", "1h"]
private let curvePositions = curveTicks.map { log($0 / 5) / log(3600.0 / 5) }

/// The start and the end of each placed label in points.
private func spans(_ placed: [AxisLabels.Placement], width: Double, character: Double) -> [(Double, Double)] {
    placed.map { label in
        let length = Double(curveTexts[label.index].count) * character
        let x = curvePositions[label.index] * width
        switch label.anchor {
        case .leading: return (x, x + length)
        case .trailing: return (x - length, x)
        }
    }
}

@Test(arguments: [(270.0, 6.5), (360.0, 6.5), (210.0, 19.0), (290.0, 19.0), (210.0, 24.0)])
func theLabelsOfThePowerCurveNeverOverlapOrLeaveThePlot(width: Double, character: Double) {
    let placed = AxisLabels.fitting(widths: curveTexts.map { Double($0.count) * character }, positions: curvePositions, plotWidth: width)
    let edges = spans(placed, width: width, character: character)
    #expect(placed.first?.index == 0)
    #expect(placed.last?.index == curveTexts.count - 1)
    #expect(edges.allSatisfy { $0.0 >= -0.001 && $0.1 <= width + 0.001 })
    for (left, right) in zip(edges, edges.dropFirst()) { #expect(left.1 + 10 <= right.0 + 0.001) }
}

@Test func theStandardTextSizeKeepsMostLabelsOfThePowerCurve() {
    let placed = AxisLabels.fitting(widths: curveTexts.map { Double($0.count) * 6.5 }, positions: curvePositions, plotWidth: 300)
    #expect(placed.count >= 6)
}

@Test func aPlotThatHoldsOneLabelShowsOneLabel() {
    #expect(AxisLabels.fitting(widths: [50, 60], positions: [0, 1], plotWidth: 60).map(\.index) == [0])
    #expect(AxisLabels.fitting(widths: [], positions: [], plotWidth: 60).isEmpty)
}

@Test func aHeartRateLaneShowsBeatsAndNotWatts() throws {
    let power = try #require(ChartLane(values: [180, 330, 402], band: 0.45...0.92, floor: 0, minimumTicks: 3))
    let heart = try #require(ChartLane(values: [97, 140, 172], band: 0...0.34))
    #expect(power.domain.lowerBound == 0)
    #expect(power.domain.contains(402))
    #expect(power.ticks == [0, 200, 400])
    #expect(heart.ticks == [100, 150])
    #expect(heart.domain.contains(97) && heart.domain.contains(172))
    // Each lane stays in its own band, so a heart rate never stands at a watt value.
    #expect((97...172).allSatisfy { heart.band.contains(heart.position(Double($0))) })
    #expect((0...402).allSatisfy { power.band.contains(power.position(Double($0))) })
    #expect(heart.position(heart.domain.upperBound) == 0.34)
    #expect(power.position(0) == 0.45)
}

@Test func aLaneHasRoundTicksAndHoldsOneValue() throws {
    let flat = try #require(ChartLane(values: [150], band: 0...1))
    #expect(flat.domain.contains(150))
    #expect(flat.domain.upperBound > flat.domain.lowerBound)
    #expect(flat.ticks == [145, 150, 155])
    #expect(AxisTicks.round(in: 0...48, minimumCount: 4) == [0, 10, 20, 30, 40])
    #expect(ChartLane(values: [], band: 0...1) == nil)
    #expect(ChartLane(values: [.nan], band: 0...1) == nil)
}

@Test func aListAndItsHeaderShareOneLayout() {
    func layout(_ widest: Double, _ width: Double, _ size: PhoneTypeScale.TextSize) -> PhoneTypeScale.RowLayout {
        PhoneTypeScale.listLayout(widestText: widest, columnCount: 3, availableWidth: width, spacing: 8, size: size)
    }
    #expect(layout(60, 196, .large) == .columns)
    #expect(layout(60.5, 196, .large) == .stacked)
    #expect(layout(60, 230, .accessibility1) == .stacked)
}

@Test func theMinutesOfARunKeepOneStepAtEachPlotWidth() {
    func minutes(_ end: Double, _ plotWidth: Double, _ label: Double = 36) -> [Double] {
        AxisTicks.fitting(in: 0...end, plotWidth: plotWidth) { _ in label }.map(\.value)
    }
    // At 131 minutes the label of 120 ends at its tick and takes the place of the label of 100.
    #expect(minutes(131, 290) == [0, 50, 100])
    #expect(minutes(48, 290) == [0, 10, 20, 30, 40])
    #expect(minutes(131, 200, 110) == [0])
    #expect(minutes(131, 0).isEmpty)
}

/// The distances between the labels of 2 lanes in points, from the bottom to the top.
private func labelGaps(_ lower: ChartLane, _ upper: ChartLane, plot: Double, label: Double) -> [Double] {
    let ticks = ChartLane.ticks(lower: lower, upper: upper, plotHeight: plot, labelHeight: label)
    let places = ticks.lower.map { lower.position($0) * plot } + ticks.upper.map { upper.position($0) * plot }
    return zip(places, places.dropFirst()).map { $1 - $0 }
}

@Test func noAxisLabelTouchesAnotherLabelAtAnyTextSize() throws {
    for hearts in [[118.0, 163], [120, 160], [100, 185], [148, 150], [90, 200]] {
        let heart = try #require(ChartLane(values: hearts, band: 0...0.34))
        let power = try #require(ChartLane(values: [0, 340], band: 0.46...0.92, floor: 0))
        for label in stride(from: 12.0, through: 60, by: 4) {
            let plot = max(290, label * 8.5)
            #expect(labelGaps(heart, power, plot: plot, label: label).allSatisfy { $0 >= label - 1e-6 })
            let ticks = ChartLane.ticks(lower: heart, upper: power, plotHeight: plot, labelHeight: label)
            #expect(ticks.lower.count >= 2 && ticks.upper.count >= 2, "\(hearts) at \(label)")
        }
    }
}

@Test func aLaneWithoutPlaceForTwoLabelsHasOne() throws {
    let lane = try #require(ChartLane(values: [120, 160], band: 0...0.34))
    #expect(lane.ticks(plotHeight: 100, labelHeight: 50).count == 1)
    #expect(lane.ticks(plotHeight: 0, labelHeight: 50).isEmpty)
    #expect(lane.ticks(plotHeight: 2000, labelHeight: 10) == lane.ticks)
}
