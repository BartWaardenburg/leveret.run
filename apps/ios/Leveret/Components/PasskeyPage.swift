import SwiftUI

extension EnvironmentValues {
    /// The page of the sensitive actions in this view, or `nil` on a page without one.
    @Entry var passkeyPage: UUID?
}

extension View {
    /// Marks a page with sensitive actions. Its passkey check closes when the runner leaves the page.
    func passkeyPage(_ page: UUID) -> some View { modifier(PasskeyPage(page: page)) }
}

private struct PasskeyPage: ViewModifier {
    let page: UUID

    @Environment(LeveretPhoneModel.self) private var model

    func body(content: Content) -> some View {
        let check = model.passkeyCheck
        content
            .environment(\.passkeyPage, page)
            .onAppear { check.pageOpened(page) }
            .onDisappear { check.pageClosed(page) }
            .alert(
                "No passkey on this iPhone",
                // Each button gives its own answer, so a dismissal by the system gives none.
                isPresented: Binding(get: { check.offersOtherDevice && check.frontPage == page }, set: { _ in })
            ) {
                Button("Use another device") { check.answerOtherDevice(true) }
                Button("Cancel", role: .cancel) { check.answerOtherDevice(false) }
            }
    }
}
