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
                if let account = summary.accountText {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account)
                            .watchFont(.text(.semibold), size: 15)
                            .foregroundStyle(Tokens.Watch.under)
                        Text("Pair Watch with the account that recorded them.")
                            .watchFont(.text(.regular), size: 13)
                            .foregroundStyle(Tokens.Watch.label)
                    }
                    .accessibilityElement(children: .combine)
                }
                if model.pairing == .sessionEnded {
                    Text("Signed out")
                        .watchFont(.text(.semibold), size: 15)
                        .foregroundStyle(Tokens.Watch.label)
                }
                ForEach(model.uploads, id: \.runId) { entry in
                    UploadQueueRow(entry: entry, state: model.uploadStates[entry.runId] ?? .waiting)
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

/// One queued run: its state, its size, and the reason of a refusal.
private struct UploadQueueRow: View {
    let entry: UploadQueueEntry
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
            Text(detail)
                .watchFont(.text(.regular), size: 14)
                .foregroundStyle(Tokens.Watch.label)
                .lineLimit(3)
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
        Text(UploadQueueSummary.megabytes(entry.byteCount))
            .watchFont(.number, size: 15)
            .foregroundStyle(Tokens.Watch.label)
    }

    private var title: String {
        switch state {
        case .waiting: return "Waiting"
        case .uploading: return "Uploading"
        case .failed: return "No connection"
        case .refused: return "Refused"
        case .viaPhone: return "Waiting for iPhone"
        }
    }

    /// The reason of a refusal, or the start of the run identifier.
    private var detail: String {
        if case let .refused(message) = state { return message }
        return "Run \(entry.runId.prefix(8))"
    }

    private var colour: Color {
        switch state {
        case .waiting: return .white
        case .uploading: return Tokens.Watch.inTarget
        case .failed: return Tokens.Watch.under
        case .refused: return Tokens.Watch.over
        case .viaPhone: return Tokens.Watch.inTarget
        }
    }
}
