import LeveretCore
import SwiftUI
import Testing
import UIKit
@testable import Leveret

/// The tags and the result pill fit a run row at the largest text size on a phone of 375 points.
@MainActor @Suite struct RunRowFitTests {
    /// 375 points without the gutters and the padding of the row.
    private static let rowWidth: CGFloat = 315

    private func width(_ view: some View, in proposed: CGFloat = rowWidth) -> CGFloat {
        let host = UIHostingController(rootView: view.environment(\.dynamicTypeSize, .accessibility5))
        return host.sizeThatFits(in: CGSize(width: proposed, height: 10_000)).width
    }

    @Test func theRaceAndFamilyTagsStack() {
        #expect(width(HStack(spacing: 5) { RaceTag(); FamilyTag(family: .steadyHard) }.fixedSize()) > Self.rowWidth)
        #expect(width(RunTags(family: .steadyHard, isRace: true)) <= Self.rowWidth)
    }

    @Test(arguments: [PowerScale.watts, .percent(ofCp: 284)])
    func theResultPillStacks(scale: PowerScale) {
        let pill = ResultPill(result: .personalBest(watts: 312, duration: "60 min"), scale: scale)
        #expect(width(pill.fixedSize()) > Self.rowWidth)
        #expect(width(pill) <= Self.rowWidth)
    }
}
