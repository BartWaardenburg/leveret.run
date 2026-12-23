import Foundation
import LeveretCore
import SwiftUI
import Testing
import UIKit
@testable import Leveret

/// The pages with sensitive actions in a real window: the end of a page, and the offer of another device.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct PasskeyPageTests {
    private static let deletionKey = "POST /account/deletion"
    private static let exportKey = "GET /account/export"
    private static let verifyKey = "POST /auth/passkey/check/verify"
    private static let offerTitle = "No passkey on this iPhone"

    /// The switches of the views under test.
    @Observable
    final class Stage {
        var showsSheet = false
        var showsDialog = false
        var path: [Int] = []
        let page = UUID()
    }

    /// A page with a sheet and a dialog over it, as the account page has.
    private struct Page: View {
        @Bindable var stage: Stage

        var body: some View {
            Color.clear
                .passkeyPage(stage.page)
                .confirmationDialog("Dialog", isPresented: $stage.showsDialog) { Button("Go on") {} }
                .sheet(isPresented: $stage.showsSheet) { DeleteAccountSheet(onExport: { _ in false }) }
        }
    }

    private struct Root: View {
        @Bindable var stage: Stage

        var body: some View {
            NavigationStack(path: $stage.path) {
                Page(stage: stage)
                    .navigationDestination(for: Int.self) { _ in Color.clear.passkeyPage(Self.pushed) }
            }
        }

        static let pushed = UUID()
    }

    /// A phone whose server needs a check, with the page in a window of the test app.
    private func onScreen(_ body: @MainActor (TestPhone, FakeServer, Stage, UIWindow) async throws -> Void) async throws {
        try await withPhone { phone, server async throws in
            server.needsPasskeyChecks = true
            await phone.signIn(as: "a")
            await phone.model.loadAccount()
            var scene: UIWindowScene?
            try await eventually("an active scene") {
                scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
                return scene != nil
            }
            let stage = Stage()
            let window = UIWindow(windowScene: try #require(scene))
            window.rootViewController = UIHostingController(rootView: Root(stage: stage).offersOtherDevice().environment(phone.model))
            window.makeKeyAndVisible()
            defer {
                window.rootViewController?.dismiss(animated: false)
                window.isHidden = true
                window.rootViewController = nil
            }
            try await eventually("the page") { phone.model.passkeyCheck.isOpen(stage.page) }
            try await body(phone, server, stage, window)
        }
    }

    /// The ways in which the deletion sheet closes. The system closes it from the top after a swipe.
    enum Closing: CaseIterable, Sendable { case cancelButton, system, presenter }

    @Test(arguments: Closing.allCases, [0, 100, 300])
    func aClosingSheetSchedulesNothing(closing: Closing, delay: Int) async throws {
        try await onScreen { phone, server, stage, window async throws in
            stage.showsSheet = true
            var sheet: UIViewController?
            try await eventually("the sheet") {
                sheet = window.rootViewController?.presentedViewController
                return sheet?.isBeingPresented == false && phone.model.passkeyCheck.openPages.count == 2
            }
            let page = try #require(phone.model.passkeyCheck.openPages.subtracting([stage.page]).first)
            server.hold(Self.verifyKey)
            let deletion = Task { await phone.model.scheduleDeletion(on: page) }
            try await server.holding(Self.verifyKey)
            switch closing {
            case .cancelButton: try Self.press("Cancel", in: window)
            case .system: sheet?.dismiss(animated: true)
            case .presenter: stage.showsSheet = false
            }
            // The closing animation of about half a second starts in the next frame.
            try await Task.sleep(for: .milliseconds(50 + delay))
            server.release(Self.verifyKey)
            #expect(await !deletion.value)
            #expect(server.count(Self.deletionKey) == 1 && server.accounts["a"]?.deletionDate == nil)
            #expect(phone.model.errorMessage == nil && !phone.model.isSchedulingDeletion)
        }
    }

    /// A tap on `Cancel` ends the actions of the sheet before the animation starts.
    @Test func cancelEndsTheSheetAtOnce() async throws {
        try await onScreen { phone, _, stage, window async throws in
            stage.showsSheet = true
            try await eventually("the sheet") { phone.model.passkeyCheck.openPages.count == 2 && Self.barButton("Cancel", in: window) != nil }
            try Self.press("Cancel", in: window)
            #expect(phone.model.passkeyCheck.openPages == [stage.page])
        }
    }

    @Test func aPageThatLeavesTheStackEndsItsActionsAtTheStart() async throws {
        try await onScreen { phone, server, stage, _ async throws in
            stage.path = [1]
            try await eventually("the second page") { phone.model.passkeyCheck.openPages == [Root.pushed] }
            try await Task.sleep(for: .seconds(1))
            server.hold(Self.verifyKey)
            let export = Task { await phone.model.exportAccount(on: Root.pushed) }
            try await server.holding(Self.verifyKey)
            stage.path = []
            try await Task.sleep(for: .milliseconds(100))
            server.release(Self.verifyKey)
            #expect(await export.value == nil)
            #expect(server.count(Self.exportKey) == 1)
            try await eventually("the first page") { phone.model.passkeyCheck.openPages == [stage.page] }
        }
    }

    /// A dialog of the page does not hide the offer.
    @Test(arguments: [true, false])
    func theOfferShowsOverAnOpenDialog(accepts: Bool) async throws {
        try await onScreen { phone, server, stage, window async throws in
            stage.showsDialog = true
            try await eventually("the dialog") { window.rootViewController?.presentedViewController?.isBeingPresented == false }
            phone.passkeys.answers = [.failure(.notOnThisDevice)]
            let export = Task { await phone.model.exportAccount(on: stage.page) }
            try await eventually("the visible offer") { Self.offer(in: window) != nil }
            phone.model.passkeyCheck.answerOtherDevice(accepts)
            #expect(await (export.value != nil) == accepts)
            #expect(server.count(Self.exportKey) == (accepts ? 2 : 1) && !phone.model.isExporting)
            try await eventually("a closed offer") { Self.offer(in: window) == nil }
        }
    }

    /// The visible alert of the offer in the windows of the scene.
    private static func offer(in window: UIWindow) -> UIAlertController? {
        for window in window.windowScene?.windows ?? [] where !window.isHidden {
            var controller = window.rootViewController
            while let next = controller {
                if let alert = next as? UIAlertController, alert.title == offerTitle, alert.viewIfLoaded?.window != nil { return alert }
                controller = next.presentedViewController
            }
        }
        return nil
    }

    /// Presses a button of a navigation bar, as a tap does.
    private static func press(_ title: String, in window: UIWindow) throws {
        let button = try #require(barButton(title, in: window))
        #expect(UIApplication.shared.sendAction(try #require(button.action), to: button.target, from: button, for: nil))
    }

    /// The button with this title in the navigation bar of the front screen.
    ///
    /// The accessibility tree does not help here. SwiftUI builds it only on a simulator with accessibility switched on, and
    /// a new simulator has it off.
    private static func barButton(_ title: String, in window: UIWindow) -> UIBarButtonItem? {
        var front = window.rootViewController
        while let next = front?.presentedViewController { front = next }
        var controllers = [front].compactMap(\.self)
        while let controller = controllers.popLast() {
            let buttons = controller.navigationItem.leadingItemGroups.flatMap { $0.barButtonItems }
            if let button = buttons.first(where: { $0.title == title }) { return button }
            controllers += controller.children
        }
        return nil
    }
}
