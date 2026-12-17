// Written by `pnpm tokens:write` from packages/tokens/src/tokens.ts. Do not edit.

/// The Reed Rhythm design tokens. Colours are `0xRRGGBB` values, sizes are points.
public enum DesignTokens {
    /// The palette colours.
    public enum Palette {
        public static let ground: UInt32 = 0xFAFAF8
        public static let surface: UInt32 = 0xFFFFFF
        public static let well: UInt32 = 0xEFECE6
        public static let railActive: UInt32 = 0xF1EEE8
        public static let border: UInt32 = 0xECE8E0
        public static let hairline: UInt32 = 0xF0ECE5
        public static let sand: UInt32 = 0xF7EFE2
        public static let paper: UInt32 = 0xFCF7EE
        public static let ink: UInt32 = 0x1F1D1A
        public static let muted: UInt32 = 0x6A6155
        public static let label: UInt32 = 0x7A7165
        public static let tick: UInt32 = 0xB9B0A2
        public static let line: UInt32 = 0xE3D6C1
        public static let olive: UInt32 = 0x56633F
        public static let deepOlive: UInt32 = 0x37422A
        public static let heather: UInt32 = 0xC9A9C0
        public static let deepHeather: UInt32 = 0x7D4470
        public static let ochre: UInt32 = 0xB08A3E
        public static let wheat: UInt32 = 0xD4A857
    }

    /// The header field colour of each run family.
    public enum FamilyField {
        public static let easy: UInt32 = 0x56633F
        public static let reps: UInt32 = 0x7D4470
        public static let long: UInt32 = 0x37422A
        public static let steadyHard: UInt32 = 0x6A6155
        public static let test: UInt32 = 0x1F1D1A
    }

    /// The text colour on the header field of each run family.
    public enum FamilyText {
        public static let easy: UInt32 = 0xFCF7EE
        public static let reps: UInt32 = 0xFCF7EE
        public static let long: UInt32 = 0xFCF7EE
        public static let steadyHard: UInt32 = 0xFCF7EE
        public static let test: UInt32 = 0xFCF7EE
    }

    /// The block colour of each step kind in the workout strip.
    public enum StepKind {
        public static let warmUp: UInt32 = 0xD4A857
        public static let work: UInt32 = 0x37422A
        public static let recovery: UInt32 = 0xE3D6C1
        public static let coolDown: UInt32 = 0xC9A9C0
    }

    /// The text colour on the block of each step kind.
    public enum StepKindText {
        public static let warmUp: UInt32 = 0x1F1D1A
        public static let work: UInt32 = 0xFCF7EE
        public static let recovery: UInt32 = 0x1F1D1A
        public static let coolDown: UInt32 = 0x1F1D1A
    }

    /// The luminous watch colours on the black ground.
    public enum Watch {
        public static let ground: UInt32 = 0x000000
        public static let inTarget: UInt32 = 0xB6D47A
        public static let over: UInt32 = 0xE3A6CF
        public static let under: UInt32 = 0xE9B45C
        public static let label: UInt32 = 0xE3D6C1
    }

    /// The block colour of each step kind in the workout strip on the watch.
    public enum WatchStepKind {
        public static let warmUp: UInt32 = 0xE9B45C
        public static let work: UInt32 = 0xB6D47A
        public static let recovery: UInt32 = 0xE3D6C1
        public static let coolDown: UInt32 = 0xE3A6CF
    }

    /// The line colour of each measured series in the charts.
    public enum Series {
        public static let pace: UInt32 = 0xB08A3E
        public static let heartRate: UInt32 = 0x7D4470
        public static let power: UInt32 = 0x56633F
    }

    /// The font families: serif for names and large numbers, sans for the interface.
    public enum Font {
        public static let serif: String = "Source Serif 4"
        public static let sans: String = "Figtree"
    }

    /// The type scale, in points.
    public enum TypeScale {
        public static let micro: Double = 10.0
        public static let xs: Double = 12.0
        public static let sm: Double = 13.0
        public static let readout: Double = 22.0
        public static let title: Double = 28.0
        public static let gauge: Double = 36.0
    }

    /// The spacing scale, in points.
    public enum Spacing {
        public static let none: Double = 0.0
        public static let xxs: Double = 2.0
        public static let xs: Double = 4.0
        public static let sm: Double = 8.0
        public static let md: Double = 16.0
        public static let lg: Double = 24.0
        public static let xl: Double = 32.0
        public static let xxl: Double = 48.0
    }

    /// The corner radii, in points.
    public enum Radius {
        public static let none: Double = 0.0
        public static let sm: Double = 4.0
        public static let md: Double = 8.0
        public static let lg: Double = 12.0
        public static let full: Double = 9999.0
    }
}
