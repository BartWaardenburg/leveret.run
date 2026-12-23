import LeveretCore
import SwiftUI

extension View {
    /// Shows the error of a failed save above the fields of this form.
    ///
    /// An alert of the root would close the sheet and drop the typed values. The root shows no alert while a form is open.
    ///
    /// `title` tells what did not happen. Without it, the form shows only the reason.
    func showsFormErrors(_ title: String? = "Not saved") -> some View { modifier(FormErrors(title: title)) }

    /// Keeps `message` in view above the fields of a form, at each scroll position, and tells it to VoiceOver.
    func pinsProblem(_ message: String?) -> some View { modifier(PinnedProblem(message: message)) }

    /// Scrolls to the `ConflictSection` of this form when it appears. The button that saves can be far below it.
    func revealsConflict(_ hasConflict: Bool) -> some View { modifier(RevealedConflict(hasConflict: hasConflict)) }
}

private struct FormErrors: ViewModifier {
    let title: String?

    @Environment(LeveretPhoneModel.self) private var model
    @State private var form = UUID()

    func body(content: Content) -> some View {
        let message = model.openForms.last == form ? model.errorMessage.map { reason in title.map { "\($0). \(reason)" } ?? reason } : nil
        content
            .pinsProblem(message)
            .onAppear { model.formOpened(form) }
            .onDisappear { model.formClosed(form) }
    }
}

private struct PinnedProblem: ViewModifier {
    let message: String?

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                if let message {
                    ProblemLabel(message)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, PhoneLayout.gutter)
                        .padding(.vertical, 12)
                        .background(Tokens.Colour.surface)
                        .overlay(alignment: .bottom) { Divider().overlay(Tokens.Colour.line) }
                        .accessibilityElement(children: .combine)
                }
            }
            .onChange(of: message) { _, message in
                if let message { AccessibilityNotification.Announcement(message).post() }
            }
    }
}

private struct RevealedConflict: ViewModifier {
    let hasConflict: Bool

    func body(content: Content) -> some View {
        ScrollViewReader { proxy in
            content.onChange(of: hasConflict) {
                if hasConflict { withAnimation { proxy.scrollTo(ConflictSection.anchor, anchor: .top) } }
            }
        }
    }
}
