import LeveretCore
import SwiftUI

/// The upload queue of the paired account: the number of waiting runs, their size, the last try,
/// the state of each run, and Retry all.
///
/// Runs that another account recorded on this watch stay in the queue of that account. The screen
/// counts them, because only a pairing with that account can send them.
struct UploadQueueView: View {
    let model: WatchModel

    var body: some View {
        let summary = model.uploadSummary
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) { headerFields(summary) }
                    VStack(alignment: .leading, spacing: 0) { headerFields(summary) }
                }
                .watchFont(.text(.semibold), size: 17)
                .lineLimit(1)
                if let lastTry = summary.lastTryText() {
                    Text(lastTry)
                        .watchFont(.text(.regular), size: 13)
                        .foregroundStyle(Tokens.Watch.label)
                }
                ForEach([UploadQueueSummary.spaceText(heldCount: model.heldCount), summary.accountText].compactMap(\.self), id: \.self) { text in
                    Text(text)
                        .watchFont(.text(.semibold), size: 15)
                        .foregroundStyle(Tokens.Watch.under)
                }
                if model.pairing == .sessionEnded {
                    Text("Signed out")
                        .watchFont(.text(.semibold), size: 15)
                        .foregroundStyle(Tokens.Watch.label)
                }
                ForEach(model.uploads, id: \.runId) { entry in
                    UploadQueueRow(
                        entry: entry, start: model.uploadStarts[entry.runId], state: model.uploadStates[entry.runId] ?? .waiting
                    )
                }
                if !model.uploads.isEmpty, model.isPaired {
                    Button("Retry all") {
                        Task { await model.retryAll() }
                    }
                    .buttonStyle(WatchButtonStyle(.primary))
                    .disabled(isUploading)
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, 4)
        }
        // An empty queue starts at its top. Without this, a scroll position from the long list can lie under the text.
        .id(model.uploads.isEmpty)
        .coversClockRow()
        .navigationTitle("Uploads")
    }

    @ViewBuilder private func headerFields(_ summary: UploadQueueSummary) -> some View {
        ForEach(Array(summary.headerFields.enumerated()), id: \.offset) { index, field in
            Text(field)
                .foregroundStyle(summary.isSynced ? Tokens.Watch.inTarget : (index == 0 ? .white : Tokens.Watch.label))
        }
    }

    private var isUploading: Bool {
        model.uploadStates.values.contains(.uploading)
    }
}

/// One queued run: its state, its size, the start of the run, and the reason of a refusal.
private struct UploadQueueRow: View {
    let entry: UploadQueueEntry
    /// The start of the run, or `nil` for a recording that the watch cannot read.
    let start: RecordingCodec.Start?
    let state: WatchModel.UploadState

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    titleText
                    Spacer(minLength: 4)
                    sizeText
                }
                VStack(alignment: .leading, spacing: 0) {
                    titleText
                    sizeText
                }
            }
            ForEach(details, id: \.self) { detail in
                Text(detail)
                    .watchFont(.text(.regular), size: 14)
                    .foregroundStyle(Tokens.Watch.label)
                    .lineLimit(3)
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.touchTarget, alignment: .leading)
        .overlay(alignment: .bottom) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
        }
        .accessibilityElement(children: .combine)
    }

    private var titleText: some View {
        Text(title)
            .watchFont(.text(.semibold), size: 17)
            .foregroundStyle(colour)
    }

    private var sizeText: some View {
        Text(UploadQueueSummary.size(entry.byteCount))
            .watchFont(.number, size: 15)
            .foregroundStyle(Tokens.Watch.label)
    }

    private var title: String {
        switch state {
        case .waiting: return "Waiting"
        case .uploading: return "Uploading"
        case .serverError: return "Server error"
        case .noConnection: return "No connection"
        case .refused: return "Refused"
        case .viaPhone: return "Waiting for iPhone"
        }
    }

    /// The start of the run, such as `Tue 15 Dec at 06:42`, and the reason of a refusal.
    private var details: [String] {
        let started = start.map { LocalMoment.start(epochMs: $0.epochMs, timeZone: $0.timeZone ?? .current) }
        guard case let .refused(message) = state else { return [started].compactMap(\.self) }
        return [started, message].compactMap(\.self)
    }

    private var colour: Color {
        switch state {
        case .waiting: return .white
        case .uploading: return Tokens.Watch.inTarget
        case .serverError, .noConnection: return Tokens.Watch.under
        case .refused: return Tokens.Watch.over
        case .viaPhone: return Tokens.Watch.inTarget
        }
    }
}
