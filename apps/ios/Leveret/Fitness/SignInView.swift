import LeveretCore
import SwiftUI

/// The sign-in screen. The app shows it without a session, and in a sheet after the server refused the session.
///
/// Without a session it also offers the demo.
///
/// "Sign in" asks for a passkey of this iPhone without a sheet when it has none. Then the screen offers a
/// passkey of another device. "Create account" registers a new passkey, which makes a new account.
/// A debug build, and a build without a server address, also shows the manual form with a server
/// address and a sign-in code.
struct SignInView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isPresented) private var isPresented
    @State private var isWorking = false
    @State private var noLocalPasskey = false
    @State private var notice: String?
    @State private var server = PhoneCredentials.device.defaultServerURL?.absoluteString ?? ""
    @State private var token = ""
    @ScaledMetric(relativeTo: .largeTitle) private var logoSize: CGFloat = 56

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Text("Welcome to Leveret")
                    .displayFont(34)
                    .foregroundStyle(Tokens.Colour.ink)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                if let warning = model.storageWarning { StorageWarningRow(text: warning).leveretCard() }
                VStack(spacing: 16) {
                    LeveretLogo()
                        .frame(width: logoSize, height: logoSize)
                        .accessibilityHidden(true)
                    Text("Sign in")
                        .displayFont(24)
                        .foregroundStyle(Tokens.Colour.ink)
                    if let notice { ProblemLabel(notice) }
                    if PhoneCredentials.device.defaultServerURL != nil { passkeyActions }
                }
                .frame(maxWidth: .infinity)
                .leveretCard()
                if PhoneCredentials.device.allowsManualSignIn { manualForm }
                if model.mode == .signedOut {
                    Button("View the demo") { model.startDemo() }
                        .scaledFont(15, weight: .semibold)
                        .tint(Tokens.Colour.deepOlive)
                        .frame(minHeight: PhoneLayout.touchTarget)
                        .disabled(isWorking)
                }
            }
            .padding(PhoneLayout.gutter)
            .padding(.top, 24)
        }
        .leveretScreen()
        .showsFormErrors(nil)
        .navigationBarTitleDisplayMode(.inline)
    }

    private static let noLocalPasskeyText = "No passkey on this iPhone."

    @ViewBuilder private var passkeyActions: some View {
        VStack(spacing: 12) {
            if noLocalPasskey {
                Text(Self.noLocalPasskeyText)
                    .scaledFont(14)
                    .foregroundStyle(Tokens.Colour.deepHeather)
                    .frame(maxWidth: .infinity)
                FilledCapsuleButton(title: "Use a passkey on another device", systemImage: "iphone") {
                    run { await model.signInWithPasskey(immediateOnly: false) }
                }
            } else {
                FilledCapsuleButton(title: isWorking ? "Signing in" : "Sign in with passkey", systemImage: "person.badge.key") {
                    run { await model.signInWithPasskey(immediateOnly: true) }
                }
            }
            Button("Create account with passkey") {
                run { await model.createAccountWithPasskey() }
            }
            .scaledFont(15, weight: .semibold)
            .tint(Tokens.Colour.deepOlive)
            .frame(minHeight: 44)
        }
        .disabled(isWorking)
    }

    private var manualForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Server and code")
            TextField("Server address", text: $server)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textContentType(.URL)
            Divider()
            SecureField("Sign-in code", text: $token)
                .submitLabel(.go)
                .onSubmit(connect)
            Button(isWorking ? "Connecting" : "Connect", action: connect)
                .scaledFont(15, weight: .semibold)
                .tint(Tokens.Colour.deepOlive)
                .frame(minHeight: 44)
                .disabled(!canConnect)
        }
        .scaledFont(16)
        .leveretCard()
    }

    private var canConnect: Bool { !isWorking && PhoneCredentials.validURL(server) != nil && !token.isEmpty }

    /// Signs in with the code of the form. The key of the keyboard does the same as the button.
    private func connect() {
        guard canConnect else { return }
        Task {
            isWorking = true
            model.errorMessage = nil
            if await model.connect(server: server, token: token) {
                token = ""
                if isPresented { dismiss() }
            }
            isWorking = false
        }
    }

    /// Runs one passkey flow and shows its outcome.
    private func run(_ flow: @escaping () async -> PasskeySignInOutcome) {
        Task {
            isWorking = true
            let outcome = await flow()
            isWorking = false
            switch outcome {
            case .signedIn:
                notice = nil
                if isPresented { dismiss() }
            case .noLocalPasskey:
                notice = nil
                noLocalPasskey = true
                announceProblem(Self.noLocalPasskeyText)
            case .cancelled:
                break
            case let .unavailable(text), let .failed(text):
                notice = text
                announceProblem(text)
            }
        }
    }
}

/// A full-width capsule with the deep olive fill, for the main action of a screen.
struct FilledCapsuleButton: View {
    let title: String
    var systemImage: String?
    let action: () -> Void

    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 50

    var body: some View {
        Button(action: action) {
            Group {
                if let systemImage {
                    Label(title, systemImage: systemImage)
                } else {
                    Text(title)
                }
            }
            .scaledFont(16, weight: .semibold)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: height)
            .padding(.horizontal, 16)
            .foregroundStyle(Tokens.Colour.paper)
            .background(Capsule().fill(Tokens.Colour.deepOlive))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

#Preview {
    NavigationStack { SignInView() }.environment(LeveretPhoneModel.demo())
}
