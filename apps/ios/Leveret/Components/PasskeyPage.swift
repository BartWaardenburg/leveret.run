import SwiftUI

extension EnvironmentValues {
    /// The page of the sensitive actions in this view, or `nil` on a page without one.
    @Entry var passkeyPage: UUID?
}

extension View {
    /// Marks a page with sensitive actions. Its passkey check closes when the runner leaves the page.
    func passkeyPage(_ page: UUID) -> some View { modifier(PasskeyPage(page: page)) }

    /// Asks for a passkey of another device when this iPhone has none. The root of the app has it one time.
    func offersOtherDevice() -> some View { modifier(OtherDeviceOffer()) }
}

private struct PasskeyPage: ViewModifier {
    let page: UUID

    @Environment(LeveretPhoneModel.self) private var model

    func body(content: Content) -> some View {
        let check = model.passkeyCheck
        content
            .environment(\.passkeyPage, page)
            .background(PageLife(onOpen: { check.pageOpened(page) }, onClose: { check.pageClosed(page) }))
    }
}

/// Tells when a page starts to close. `onDisappear` comes after the closing animation, and an action could go on until then.
private struct PageLife: UIViewControllerRepresentable {
    let onOpen: () -> Void
    let onClose: () -> Void

    func makeUIViewController(context: Context) -> Controller { Controller(onOpen: onOpen, onClose: onClose) }

    func updateUIViewController(_ controller: Controller, context: Context) {
        (controller.onOpen, controller.onClose) = (onOpen, onClose)
    }

    final class Controller: UIViewController {
        var onOpen: () -> Void
        var onClose: () -> Void

        init(onOpen: @escaping () -> Void, onClose: @escaping () -> Void) {
            (self.onOpen, self.onClose) = (onOpen, onClose)
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            onOpen()
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            guard !isCovered else { return }
            guard let transition = transitionCoordinator, transition.isInteractive else { return onClose() }
            // The runner can still pull the page back during a swipe.
            transition.notifyWhenInteractionChanges { [weak self] in
                if !$0.isCancelled { self?.onClose() }
            }
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            if !isCovered { onClose() }
        }

        /// `true` while another screen comes over the page, which stays open under it.
        private var isCovered: Bool { presentedViewController?.isBeingPresented == true }
    }
}

/// The offer has its own window. An open dialog of a page would hide an alert of that page.
private struct OtherDeviceOffer: ViewModifier {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var window: UIWindow?

    func body(content: Content) -> some View {
        content.onChange(of: model.passkeyCheck.offersOtherDevice) { _, offers in
            if offers { show(model.passkeyCheck) } else { hide() }
        }
    }

    private func show(_ check: PasskeyCheck) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else {
            return check.answerOtherDevice(false)
        }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert
        let content = UIHostingController(rootView: OtherDeviceAlert(check: check))
        content.view.backgroundColor = .clear
        window.rootViewController = content
        // The window does not become the key window, because the passkey sheet shows over the key window.
        window.isHidden = false
        self.window = window
    }

    private func hide() {
        guard let window else { return }
        self.window = nil
        guard let alert = window.rootViewController?.presentedViewController else { return window.isHidden = true }
        alert.dismiss(animated: true) { window.isHidden = true }
    }
}

private struct OtherDeviceAlert: View {
    let check: PasskeyCheck

    var body: some View {
        Color.clear
            .alert(
                "No passkey on this iPhone",
                // Each button gives its own answer, so a dismissal by the system gives none.
                isPresented: Binding(get: { check.offersOtherDevice }, set: { _ in })
            ) {
                Button("Use another device") { check.answerOtherDevice(true) }
                Button("Cancel", role: .cancel) { check.answerOtherDevice(false) }
            }
            .tint(Tokens.Colour.deepOlive)
    }
}
