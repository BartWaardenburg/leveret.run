import LeveretCore
import SwiftUI

/// Tells a problem that appears on the screen to VoiceOver. The focus can be on another element at that time.
@MainActor
func announceProblem(_ text: String) { AccessibilityNotification.Announcement(text).post() }

extension View {
    /// Shows the error of a failed save above the fields of this form.
    ///
    /// An alert of the root would close the sheet and drop the typed values. The root shows no alert while a form is open.
    ///
    /// `title` tells what did not happen. Without it, the form shows only the reason.
    func showsFormErrors(_ title: String? = "Not saved") -> some View { modifier(FormErrors(title: title)) }

    /// Keeps `message` in view above the fields of a form, at each scroll position, and tells it to VoiceOver.
    func pinsProblem(_ message: String?) -> some View { modifier(PinnedProblem(problem: message.map { FormProblem(title: nil, reason: $0) })) }

    /// Scrolls to the `ConflictSection` of this form when it appears. The button that saves can be far below it.
    func revealsConflict(_ hasConflict: Bool) -> some View { modifier(RevealedConflict(hasConflict: hasConflict)) }
}

private struct FormErrors: ViewModifier {
    let title: String?

    @Environment(LeveretPhoneModel.self) private var model
    @State private var form = UUID()

    func body(content: Content) -> some View {
        let reason = model.openForms.last == form ? model.errorMessage : nil
        content
            .modifier(PinnedProblem(problem: reason.map { FormProblem(title: title, reason: $0) }))
            .onAppear { model.formOpened(form) }
            .onDisappear { model.formClosed(form) }
    }
}

/// A failed action of a form: what did not happen, when the form tells it, and the reason.
private struct FormProblem: Equatable {
    let title: String?
    let reason: String

    var announcement: String { title.map { "\($0). \(reason)" } ?? reason }
}

private struct PinnedProblem: ViewModifier {
    let problem: FormProblem?

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                if let problem {
                    ProblemLabel(problem.title ?? problem.reason, detail: problem.title == nil ? nil : problem.reason)
                        .padding(.horizontal, PhoneLayout.gutter)
                        .padding(.vertical, 12)
                        .background(Tokens.Colour.canvas)
                }
            }
            .onChange(of: problem) { _, problem in
                if let problem { announceProblem(problem.announcement) }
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
