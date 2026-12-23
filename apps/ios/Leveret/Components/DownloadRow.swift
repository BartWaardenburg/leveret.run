import LeveretCore
import SwiftUI

/// A file that the runner can download: its size, the progress with `Cancel`, and then the share sheet.
struct DownloadRow: View {
    let item: DownloadItem
    let title: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.passkeyPage) private var page
    @AccessibilityFocusState private var isStartFocused: Bool

    var body: some View {
        content
            // The start button is a new view after a cancel, so VoiceOver would lose it.
            .onChange(of: model.downloadState(item) == nil) { _, isStart in isStartFocused = isStart }
    }

    @ViewBuilder private var content: some View {
        switch model.downloadState(item) {
        case nil:
            Button { model.startDownload(item, on: page) } label: {
                AdaptiveRow {
                    Label(title, systemImage: "square.and.arrow.down").labelStyle(.iconWhenRoomy)
                    if let bytes = item.expectedBytes {
                        Spacer(minLength: 0)
                        Text(OfflineMaps.size(bytes)).foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
            .accessibilityFocused($isStartFocused)
            .accessibilityLabel(["Download \(title)", item.expectedBytes.map(OfflineMaps.size)].compactMap(\.self).joined(separator: ", "))
        case let .running(received, expected):
            VStack(alignment: .leading, spacing: 8) {
                AdaptiveRow {
                    Text(title).foregroundStyle(Tokens.Colour.ink)
                    Spacer(minLength: 0)
                    Text(Self.progressText(received: received, expected: expected))
                        .monospacedDigit()
                        .foregroundStyle(Tokens.Colour.muted)
                }
                if let expected {
                    ProgressView(value: Double(min(received, expected)), total: Double(expected))
                        .tint(Tokens.Colour.olive)
                        .accessibilityLabel("Download of \(title)")
                } else {
                    ProgressView()
                }
                Button("Cancel", role: .cancel) { model.cancelDownload(item) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Cancel download of \(title)")
            }
        case let .ready(url):
            ShareLink(item: url) { Label("Share \(title.prefix(1).lowercased() + title.dropFirst())", systemImage: "square.and.arrow.up").labelStyle(.iconWhenRoomy) }
        case let .failed(reason):
            VStack(alignment: .leading, spacing: 8) {
                Text(title).foregroundStyle(Tokens.Colour.ink)
                Text(reason)
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.deepHeather)
                Button("Download again", systemImage: "arrow.clockwise") { model.startDownload(item, on: page) }
                    .labelStyle(.iconWhenRoomy)
                    .buttonStyle(.borderless)
            }
        }
    }

    /// The bytes that arrived, as `12 MB of 340 MB`. An archive with a damaged file can be larger than its announced size.
    static func progressText(received: Int, expected: Int?) -> String {
        guard let expected else { return OfflineMaps.size(received) }
        return "\(OfflineMaps.size(min(received, expected))) of \(OfflineMaps.size(expected))"
    }
}
