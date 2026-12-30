import Foundation

/// The bars of a run signature at a small size.
public enum SignatureBars {
    /// Returns `values` as `count` bars, each the mean of the values in its part. A part without a value has no bar.
    ///
    /// A signature with `count` values or less stays as it is.
    public static func resampled(_ values: [Double?], count: Int) -> [Double?] {
        guard count > 0, values.count > count else { return values }
        return (0..<count).map { index in
            let part = values[(index * values.count / count)..<((index + 1) * values.count / count)].compactMap { $0 }
            return part.isEmpty ? nil : part.reduce(0, +) / Double(part.count)
        }
    }
}
