import Foundation

/// The names of the routes that the phone makes from another route.
enum RouteNames {
    /// `name`, or `name` with the first free number when `taken` has it, for example `Canal loop reversed 2`.
    static func free(_ name: String, taken: some Sequence<String>) -> String {
        let taken = Set(taken.map { $0.lowercased() })
        guard taken.contains(name.lowercased()) else { return name }
        var number = 2
        while taken.contains("\(name) \(number)".lowercased()) { number += 1 }
        return "\(name) \(number)"
    }
}
