import Foundation
import LeveretCore
import LeveretDevice
import Synchronization
import Testing
@testable import Leveret

/// Waits until `condition` holds, and fails the test after 5 seconds.
@MainActor
func eventually(_ expected: String, _ condition: @MainActor () -> Bool) async throws {
    for _ in 0..<1000 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(5))
    }
    struct Timeout: Error, CustomStringConvertible { let description: String }
    throw Timeout(description: "No \(expected) after 5 seconds")
}

/// A Keychain in memory.
final class MemoryKeychain: SessionKeychain {
    private(set) var item: Data?

    init(_ session: StoredSession? = nil) { item = session?.encoded() }

    func read() -> Data? { item }

    func add(_ item: Data) -> Bool {
        self.item = item
        return true
    }

    func remove() -> Bool {
        item = nil
        return true
    }
}

/// The passkeys of a test phone. A sheet closes when its task ends.
@MainActor
final class TestPasskeys: PasskeyAuthorizer {
    struct Request: Equatable {
        let challenge: Data
        let relyingParty: String
        let allowedCredentials: [Data]
        let userVerification: String?
        let immediateOnly: Bool
    }

    static let assertion = PasskeyAssertion(
        credentialId: Data([1]), clientDataJSON: Data(), authenticatorData: Data(), signature: Data(), userId: nil
    )

    /// The answers of the next sheets. After the last one, each sheet gives the passkey.
    var answers: [Result<PasskeyAssertion, PasskeyError>] = []
    /// `true` while each sheet stays open until ``close()``.
    var staysOpen = false
    /// `true` while a cancelled sheet stays on the screen, as the system does during its animation.
    var closesSlowly = false
    private(set) var requests: [Request] = []
    /// The number of open sheets. The system shows one.
    private(set) var openSheets = 0

    func assert(
        challenge: Data, relyingParty: String, allowedCredentials: [Data], userVerification: String?, immediateOnly: Bool
    ) async throws(PasskeyError) -> PasskeyAssertion {
        requests.append(Request(
            challenge: challenge, relyingParty: relyingParty, allowedCredentials: allowedCredentials, userVerification: userVerification,
            immediateOnly: immediateOnly
        ))
        #expect(openSheets == 0)
        openSheets += 1
        defer { openSheets -= 1 }
        while staysOpen, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(2)) }
        // A cancelled task does not sleep, so another task waits for the end of the animation.
        while closesSlowly, Task.isCancelled { await Task { try? await Task.sleep(for: .milliseconds(2)) }.value }
        if Task.isCancelled { throw .cancelled }
        return try answers.isEmpty ? Self.assertion : answers.removeFirst().get()
    }

    func register(challenge: Data, relyingParty: String, userName: String, userId: Data) async throws(PasskeyError) -> PasskeyRegistration {
        throw .notAvailable("No registration in the tests")
    }

    /// The requests of passkey checks. Only their options name the passkeys of the account.
    var checks: [Request] { requests.filter { !$0.allowedCredentials.isEmpty } }

    /// Ends the open sheet with its answer.
    func close() { staysOpen = false }
}

/// The time of a test phone: the clock that the runner can set, and the seconds since the start of the device.
final class TestClock: Sendable {
    private let state = Mutex((now: Sample.now, uptime: 90_000.0))

    var now: Date { state.withLock { $0.now } }
    var uptime: TimeInterval { state.withLock { $0.uptime } }

    /// Lets `seconds` go by.
    func advance(_ seconds: TimeInterval) {
        state.withLock {
            $0.now += seconds
            $0.uptime += seconds
        }
    }

    /// Sets the clock `seconds` later, or earlier for a negative value. No time goes by.
    func set(_ seconds: TimeInterval) { state.withLock { $0.now += seconds } }

    /// Starts the device again. The uptime starts at zero.
    func restartDevice() { state.withLock { $0.uptime = 0 } }
}

/// One iPhone with its own folder, Keychain, defaults and network, and the store with the widget wiring of the app.
@MainActor
final class TestPhone {
    let server: FakeServer
    let folder: URL
    let network = MapNetwork(followsPath: false)
    let snapshots: SharedSnapshotStore
    let clock = TestClock()
    let passkeys = TestPasskeys()
    private let keychain: MemoryKeychain
    private let defaults: UserDefaults
    private let defaultsName: String
    private let surfaces: PhoneSystemSurfaces
    private(set) var model: LeveretPhoneModel

    var cacheFolder: URL { folder.appendingPathComponent("cache", isDirectory: true) }
    var temporaryFolder: URL { folder.appendingPathComponent("tmp", isDirectory: true) }
    var tileFolder: URL { folder.appendingPathComponent("tiles", isDirectory: true) }
    var storedSession: StoredSession? { keychain.read().flatMap(StoredSession.decode) }

    /// With `session`, the phone starts with a stored session of an earlier launch.
    init(_ server: FakeServer, session: StoredSession? = nil) throws {
        self.server = server
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("phone-\(UUID().uuidString)", isDirectory: true)
        keychain = MemoryKeychain(session)
        defaultsName = "phone-tests-\(UUID().uuidString)"
        defaults = try #require(UserDefaults(suiteName: defaultsName))
        if session != nil { defaults.set(server.baseURL.absoluteString, forKey: "leveret.serverURL") }
        snapshots = SharedSnapshotStore(directory: folder.appendingPathComponent("group", isDirectory: true))
        surfaces = PhoneSystemSurfaces(publisher: SharedSnapshotPublisher(store: snapshots))
        model = Self.model(server, folder: folder, keychain: keychain, defaults: defaults, network: network, clock: clock, passkeys: passkeys)
        connectSurfaces()
    }

    /// Ends the process of the app and starts it again. The disk, the Keychain and the defaults stay.
    func relaunch() async {
        model = Self.model(server, folder: folder, keychain: keychain, defaults: defaults, network: network, clock: clock, passkeys: passkeys)
        connectSurfaces()
        await model.start()
    }

    func signIn(as account: String) async {
        server.passkeyAccount = account
        let outcome = await model.signInWithPasskey(immediateOnly: false)
        #expect(outcome == .signedIn)
    }

    func cleanUp() {
        server.stop()
        UserDefaults.standard.removePersistentDomain(forName: defaultsName)
        try? FileManager.default.removeItem(at: folder)
    }

    /// The files of the phone that hold `text`.
    func files(containing text: String) -> [String] {
        guard let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil) else { return [] }
        return files.compactMap { $0 as? URL }.filter { (try? Data(contentsOf: $0))?.range(of: Data(text.utf8)) != nil }.map(\.lastPathComponent)
    }

    private func connectSurfaces() {
        let surfaces = surfaces
        model.sharedStateDidChange = { [weak model] in
            if let model { surfaces.modelChanged(model) }
        }
        model.accountWillChange = { surfaces.accountWillChange() }
    }

    private static func model(
        _ server: FakeServer, folder: URL, keychain: MemoryKeychain, defaults: UserDefaults, network: MapNetwork,
        clock: TestClock, passkeys: TestPasskeys
    ) -> LeveretPhoneModel {
        return LeveretPhoneModel(
            cacheDirectory: folder.appendingPathComponent("cache", isDirectory: true),
            now: { clock.now },
            passkeys: passkeys,
            transport: PhoneTransport(session: FakeServer.session(), authSender: server),
            credentials: PhoneCredentials(defaults: defaults, keychain: keychain, defaultServerURL: server.baseURL),
            defaults: defaults,
            network: network,
            tileRoot: folder.appendingPathComponent("tiles", isDirectory: true),
            exports: ExportFiles(temporaryFolder: folder.appendingPathComponent("tmp"), uptime: { clock.uptime })
        )
    }
}

/// Runs `body` with a phone and a server that has the accounts `a` and `b`, and removes the files of the phone after it.
@MainActor
func withPhone(session: StoredSession? = nil, _ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
    let server = try FakeServer()
    server.accounts = ["a": Sample.account("Alpha"), "b": Sample.account("Beta")]
    server.tokens = ["code-a": "a", "code-b": "b"]
    let phone = try TestPhone(server, session: session)
    defer { phone.cleanUp() }
    try await body(phone, server)
}

/// The values of the tests. Tuesday 22 December 2026 is today.
enum Sample {
    static let today = "2026-12-22"
    static let now = Date(timeIntervalSince1970: 1_797_930_000)
    static let easy = WorkoutSource.template(templateId: "easy", values: ["minutes": 45])
    static let long = WorkoutSource.template(templateId: "long", values: ["km": 18])

    /// An account whose names all hold `name`, with one run, two planned runs and one route.
    static func account(_ name: String) -> FakeAccount {
        let run = run(id: "\(name)-run".lowercased(), title: "\(name) loop")
        var account = FakeAccount()
        account.runs = [run]
        account.details = [run.id: RunDetail(run: run, columns: RunColumns(elapsedSec: Array(0...600)))]
        account.routes = [route(id: "\(name)-route".lowercased(), name: "\(name) route")]
        account.scheduled = [
            planned("\(name)-wed".lowercased(), on: "2026-12-23", name: "\(name) easy", routeId: "\(name)-route".lowercased()),
            planned("\(name)-fri".lowercased(), on: "2026-12-25", name: "\(name) long"),
        ]
        return account
    }

    static func run(id: String, title: String) -> RunRecord {
        RunRecord(
            id: id, sourceId: "source-\(id)", filename: "\(id).fit", startedAt: 1_797_840_000_000, durationSec: 600, distanceM: 2000,
            title: title, localDate: "2026-12-21", signature64: RunSignature(paceSecPerKm: [], heartRateBpm: []), bestPowers: [], changeSeq: 1
        )
    }

    static func route(id: String, name: String) -> RouteRecord {
        RouteRecord(
            id: id, name: name, distanceM: 2000, elevationGainM: 10, shape: .loop, surfaceBreakdown: [], waytypeBreakdown: [],
            polyline: RoutePolyline.encode([GeoPoint(lat: 52.1, lon: 4.9), GeoPoint(lat: 52.11, lon: 4.91)]), changeSeq: 1
        )
    }

    static let race = GoalRace(name: "City Half", date: "2027-02-14", distanceKm: 21.0975, targetMinSec: 6200, targetMaxSec: 6400)

    /// An account with a goal race, a prediction for it, and two runs that the rules add.
    static func racer(_ name: String) -> FakeAccount {
        var account = account(name)
        account.plan = TrainingPlan(goalRace: race, blockWeeks: [], adaptations: [], updatedAt: 1, changeSeq: 1, revision: 1)
        account.prediction = prediction(seconds: 6432)
        account.generated = ["2026-12-26", "2026-12-28"].map { date in
            var run = planned("plan-\(date)", on: date, name: "\(name) plan")
            run.origin = .plan
            run.locked = false
            return run
        }
        return account
    }

    static func prediction(seconds: Double, history: [PredictionPoint] = []) -> PredictionDocument {
        let goal = RacePrediction(distanceM: 21097.5, seconds: seconds, lowSeconds: seconds - 300, highSeconds: seconds + 300, powerWatts: 261)
        return PredictionDocument(
            cpWatts: 280, goalRace: race, goal: goal, target: PredictionTarget(targetSeconds: 6300, requiredCpWatts: 286, gapWatts: 6, insideRange: true),
            standard: [goal], history: history
        )
    }

    static func planned(_ id: String, on date: String, name: String, routeId: String? = nil) -> ScheduledRun {
        ScheduledRun(id: id, date: date, source: easy, workout: WorkoutTitle(name: name, family: .easy), routeId: routeId)
    }
}
