import SwiftUI

/// The alert of a failed action: a heather surface with an error mark, a message, and an optional detail.
struct ProblemLabel: View {
    let message: String
    let detail: String?

    init(_ message: String, detail: String? = nil) { (self.message, self.detail) = (message, detail) }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ErrorMark(size: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(message).scaledFont(16, weight: .semibold)
                if let detail { Text(detail).scaledFont(15) }
            }
            .foregroundStyle(Tokens.Colour.ink)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 13)
        .padding(.horizontal, 15)
        .background {
            Self.shape.fill(Tokens.Colour.surface).overlay { Self.shape.fill(Tokens.Colour.heather.opacity(0.22)) }
        }
        .overlay { Self.shape.strokeBorder(Tokens.Colour.deepHeather, lineWidth: 1) }
        .accessibilityElement(children: .combine)
    }

    private static let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
}

/// The error of one field, in the row below that field.
struct FieldProblem: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            ErrorMark(size: 16).padding(.top, 2)
            Text(text)
                .scaledFont(15, weight: .medium)
                .foregroundStyle(Tokens.Colour.deepHeather)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A deep heather disc with an exclamation mark. It scales with the iOS text size.
private struct ErrorMark: View {
    @ScaledMetric private var size: CGFloat

    init(size: CGFloat) { _size = ScaledMetric(wrappedValue: size, relativeTo: .body) }

    var body: some View {
        Image(systemName: "exclamationmark.circle.fill")
            .resizable()
            .symbolRenderingMode(.palette)
            .foregroundStyle(Tokens.Colour.paper, Tokens.Colour.deepHeather)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}
