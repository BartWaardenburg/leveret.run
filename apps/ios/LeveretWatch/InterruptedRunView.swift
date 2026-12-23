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
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    LeveretMark().frame(width: 16, height: 16)
                    MicroLabel("Leveret", size: 13)
                }
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 4) {
                        Circle().fill(Tokens.Watch.under).frame(width: 6, height: 6)
                        ViewThatFits(in: .horizontal) {
                            MicroLabel("Interrupted run found", size: 12, colour: Tokens.Watch.under)
                            MicroLabel("Interrupted run", size: 12, colour: Tokens.Watch.under)
                        }
                    }
                    Text(run.name ?? "Run")
                        .watchFont(.text(.semibold), size: 16)
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            time
                            distance
                        }
                        VStack(alignment: .leading, spacing: 0) {
                            time
                            distance
                        }
                    }
                    .foregroundStyle(.white)
                    .lineLimit(1)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.Watch.raised))
                .accessibilityElement(children: .combine)
                Button(action: resume) {
                    Label("Resume run", systemImage: "play.fill")
                }
                .buttonStyle(WatchButtonStyle(.primary))
                Button(action: save) {
                    Label("Save as is", systemImage: "stop.fill")
                }
                .buttonStyle(WatchButtonStyle(.secondary, minHeight: Tokens.Watch.primaryTarget))
                .padding(.top, 6)
                if saveFailed {
                    Text("Save failed")
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                        .frame(maxWidth: .infinity)
                }
                if queuedCount > 0 {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up")
                            .watchFont(.text(.bold), size: 11)
                        Text(queuedCount == 1 ? "1 run queued" : "\(queuedCount) runs queued")
                            .watchFont(.text(.regular), size: 13)
                    }
                    .foregroundStyle(Tokens.Watch.label)
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 4)
        }
        .coversClockRow()
    }

    private var time: some View {
        Text(WatchFormat.clock(run.elapsedSec + 1)).watchFont(.hero, size: 28)
    }

    private var distance: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(display.distanceText(run.distanceM, decimals: 1)).watchFont(.hero, size: 28)
            Text(display.unit.symbol)
                .watchFont(.text(.medium), size: 13)
                .foregroundStyle(Tokens.Watch.label)
        }
    }
}
