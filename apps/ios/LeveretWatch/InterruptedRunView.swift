import LeveretCore
import SwiftUI

/// The screen at launch after a run stopped without a finish, for example after a crash.
///
/// The watch never resumes a run without a tap. Resume run continues the same recording.
/// Save as is ends the run with the samples up to the interruption.
struct InterruptedRunView: View {
    let run: InterruptedRun
    let display: WatchDisplay
    let queuedCount: Int
    /// `true` when the last save as is failed.
    let saveFailed: Bool
    let resume: () -> Void
    let save: () -> Void

    var body: some View {
        ClockRowScreen {
            HStack(spacing: 6) {
                LeveretMark().frame(width: 14, height: 14)
                MicroLabel("Leveret", size: 12, role: .live)
            }
        } content: {
            VStack(spacing: 6) {
                ViewThatFits(in: .vertical) {
                    facts(hasName: true)
                    facts(hasName: false)
                }
                .frame(maxHeight: .infinity, alignment: .top)
                Button(action: resume) {
                    Label("Resume run", systemImage: "play.fill")
                }
                .buttonStyle(WatchButtonStyle.pinned(.primary))
                Button(action: save) {
                    Label("Save as is", systemImage: "stop.fill")
                }
                .buttonStyle(WatchButtonStyle.pinned(.secondary))
            }
        }
    }

    /// The run in a card, then the runs that wait for upload. A failed save replaces the title of the card.
    private func facts(hasName: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 1) {
                ViewThatFits(in: .horizontal) {
                    title(saveFailed ? "Save failed" : "Interrupted run found")
                    title(saveFailed ? "Save failed" : "Interrupted run")
                }
                if hasName {
                    Text(run.name ?? "Run")
                        .watchFont(.text(.semibold), size: 14, role: .live)
                        .foregroundStyle(.white)
                }
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    time
                    distance
                }
                .foregroundStyle(.white)
                .minimumScaleFactor(0.6)
            }
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.Watch.raised))
            .accessibilityElement(children: .combine)
            if hasName, queuedCount > 0 {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.up")
                        .watchFont(.text(.bold), size: 11, role: .live)
                    Text(queuedCount == 1 ? "1 run queued" : "\(queuedCount) runs queued")
                        .watchFont(.text(.regular), size: 13, role: .live)
                }
                .foregroundStyle(Tokens.Watch.label)
                .frame(maxWidth: .infinity)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func title(_ text: String) -> some View {
        MicroLabel(text, size: 11, colour: Tokens.Watch.under, role: .live)
    }

    private var time: some View {
        Text(WatchFormat.clock(run.elapsedSec + 1)).watchFont(.hero, size: 26)
    }

    private var distance: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(display.distanceText(run.distanceM, decimals: 1)).watchFont(.hero, size: 26)
            Text(display.unit.symbol)
                .watchFont(.text(.medium), size: 13, role: .live)
                .foregroundStyle(Tokens.Watch.label)
        }
    }
}
