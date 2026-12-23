import UIKit

/// One `UIApplication` background task.
@MainActor
final class BackgroundTask {
    private let name: String
    private var identifier = UIBackgroundTaskIdentifier.invalid

    init(name: String) {
        self.name = name
    }

    func begin() {
        identifier = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            self?.end()
        }
    }

    func end() {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
        identifier = .invalid
    }
}
