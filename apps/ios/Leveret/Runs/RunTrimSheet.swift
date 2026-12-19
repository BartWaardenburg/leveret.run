import LeveretCore
import SwiftUI

/// Trims the start and the end of a run, or restores the original run.
///
/// The trim is non-destructive: the server keeps the original samples, and `Restore original` gives them back.
struct RunTrimSheet: View {
    let detail: RunDetail

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var range = RunTrimRange(startSec: 0, endSec: 0)
    @State private var isSending = false

    private var timeline: Int { max(RunTrim.minimumSec, detail.trimTimelineSec) }
    private var initial: RunTrimRange { detail.trim ?? RunTrimRange(startSec: 0, endSec: timeline) }
    /// The range that a new trim can keep: the current trim, or the full run. Only a restore widens it again.
    private var window: RunTrimRange { RunTrim.clamped(initial, durationSec: timeline) }
    private static let columns = ["Now", "Trimmed", "Change"]

    /// The change of the duration, or a dash when the runner moved no end.
    private var changeText: String {
        let seconds = range.durationSec - window.durationSec
        return seconds == 0 ? "-" : RunFormat.signedDuration(seconds: Double(seconds))
    }

    private var canApply: Bool {
        RunTrim.isValid(range, durationSec: timeline) && range != window && !RunTrim.isFull(range, durationSec: timeline) && !isSending
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TrimPreview(detail: detail, range: range, timeline: timeline)
                        .frame(height: 56)
                        .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
                    CompareGrid {
                        CompareHeader(name: "Measure", columns: Self.columns)
                        CompareRow(
                            name: "Duration",
                            columns: Self.columns,
                            values: [
                                RunFormat.duration(seconds: Double(window.durationSec)),
                                RunFormat.duration(seconds: Double(range.durationSec)),
                                changeText,
                            ],
                            strongColumn: 1
                        )
                    }
                }
                Section("Start") {
                    TrimControl(label: "Start", seconds: startBinding, bounds: window.startSec...max(window.startSec, window.endSec - RunTrim.minimumSec))
                }
                Section("End") {
                    TrimControl(label: "End", seconds: endBinding, bounds: (window.startSec + RunTrim.minimumSec)...max(window.startSec + RunTrim.minimumSec, window.endSec))
                }
                if detail.trim != nil {
                    Section {
                        Text("Restore the original to widen the range again.")
                            .font(.system(size: 13))
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                }
                if detail.canRestore {
                    Section {
                        Button("Restore original", systemImage: "arrow.uturn.backward") {
                            send { await model.restoreRun(id: detail.run.id) }
                        }
                        .disabled(isSending)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .navigationTitle("Trim run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply trim") {
                        let chosen = range
                        send { await model.trimRun(id: detail.run.id, range: chosen) }
                    }
                    .disabled(!canApply)
                }
            }
            .onAppear { range = window }
        }
        .presentationDetents([.large])
    }

    private var startBinding: Binding<Int> {
        Binding(
            get: { range.startSec },
            set: { range = RunTrim.clamped(RunTrimRange(startSec: $0, endSec: range.endSec), within: window) }
        )
    }

    private var endBinding: Binding<Int> {
        Binding(
            get: { range.endSec },
            set: { range = RunTrim.clamped(RunTrimRange(startSec: range.startSec, endSec: $0), within: window) }
        )
    }

    private func send(_ action: @escaping @MainActor () async -> Bool) {
        isSending = true
        Task {
            if await action() { dismiss() }
            isSending = false
        }
    }
}

/// One end of the trim: the time, a slider, and 1-second nudge buttons.
private struct TrimControl: View {
    let label: String
    @Binding var seconds: Int
    let bounds: ClosedRange<Int>

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(RunFormat.duration(seconds: Double(seconds)))
                    .font(.system(size: 22, weight: .semibold).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.ink)
                Spacer()
                HStack(spacing: 8) {
                    nudge("minus", by: -1)
                    nudge("plus", by: 1)
                }
            }
            Slider(
                value: Binding(get: { Double(seconds) }, set: { seconds = Int($0.rounded()) }),
                in: Double(bounds.lowerBound)...Double(max(bounds.lowerBound + 1, bounds.upperBound)),
                step: 1
            )
            .tint(Tokens.Colour.olive)
            .accessibilityLabel(label)
            .accessibilityValue(RunFormat.duration(seconds: Double(seconds)))
        }
        .padding(.vertical, 4)
    }

    private func nudge(_ symbol: String, by step: Int) -> some View {
        Button {
            seconds = min(bounds.upperBound, max(bounds.lowerBound, seconds + step))
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .semibold))
                .frame(width: 36, height: 32)
        }
        .buttonStyle(.bordered)
        .tint(Tokens.Colour.ink)
        .accessibilityLabel("\(label) \(step < 0 ? "1 second earlier" : "1 second later")")
    }
}

/// The power of the run with the cut parts dimmed, so the runner sees what the trim removes.
private struct TrimPreview: View {
    let detail: RunDetail
    let range: RunTrimRange
    let timeline: Int

    var body: some View {
        let offset = detail.trim?.startSec ?? 0
        let samples = zip(detail.columns.elapsedSec, detail.columns.powerW).compactMap { second, watts in
            watts.map { (second: second + offset, watts: $0) }
        }
        let peak = max(samples.map(\.watts).max() ?? 1, 1)
        Canvas { context, size in
            guard timeline > 0 else { return }
            let scale = size.width / CGFloat(timeline)
            for sample in samples {
                let x = CGFloat(sample.second) * scale
                let height = max(2, size.height * CGFloat(sample.watts / peak))
                let kept = sample.second >= range.startSec && sample.second <= range.endSec
                let bar = CGRect(x: x, y: size.height - height, width: max(1, scale), height: height)
                context.fill(Path(bar), with: .color(kept ? Tokens.Colour.olive : Tokens.Colour.line))
            }
            for second in [range.startSec, range.endSec] {
                let x = CGFloat(second) * scale
                context.fill(Path(CGRect(x: x - 1, y: 0, width: 2, height: size.height)), with: .color(Tokens.Colour.ink))
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Kept from \(RunFormat.duration(seconds: Double(range.startSec))) to \(RunFormat.duration(seconds: Double(range.endSec)))")
    }
}
