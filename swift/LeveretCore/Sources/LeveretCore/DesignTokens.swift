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

    /// The route on the map, from packages/tokens/src/mapTheme.ts.
    public enum Map {
        /// The colours of the route, the marks and the lenses in one colour scheme.
        public struct Theme: Hashable, Sendable {
            public let ground: UInt32
            public let easy: UInt32
            public let inTarget: UInt32
            public let run: UInt32
            public let over: UInt32
            public let under: UInt32
            public let route: UInt32
            public let casing: UInt32
            public let outline: UInt32
            public let outlineOpacity: Double
            public let chevron: UInt32
            public let planned: UInt32
            public let plannedOpacity: Double
            public let selectedEdge: UInt32
            public let selectedCore: UInt32
            public let distanceFill: UInt32
            public let distanceRing: UInt32
            public let distanceRingOpacity: Double
            public let distanceNumber: UInt32
            public let startFill: UInt32
            public let startInk: UInt32
            public let finishFill: UInt32
            public let finishInk: UInt32
            public let puckHalo: UInt32
            public let puckHaloOpacity: Double
            public let puckRing: UInt32
            public let puckCore: UInt32
            public let outlineWidth: Double
            public let targetRamp: [UInt32]
            public let powerRamp: [UInt32]
            public let paceRamp: [UInt32]
            public let heartRateRamp: [UInt32]
            public let gradeRamp: [UInt32]
        }

        public static let light = Theme(
            ground: 0xF3EEE3,
            easy: 0x8C8273,
            inTarget: 0x56633F,
            run: 0x56633F,
            over: 0x7D4470,
            under: 0x8A6C30,
            route: 0x37422A,
            casing: 0xFFFFFF,
            outline: 0x1F1D1A,
            outlineOpacity: 0.16,
            chevron: 0xFFFFFF,
            planned: 0x1F1D1A,
            plannedOpacity: 0.3,
            selectedEdge: 0x7D4470,
            selectedCore: 0xFCF7EE,
            distanceFill: 0xFFFFFF,
            distanceRing: 0x1F1D1A,
            distanceRingOpacity: 0.3,
            distanceNumber: 0x1F1D1A,
            startFill: 0x37422A,
            startInk: 0xFFFFFF,
            finishFill: 0xFFFFFF,
            finishInk: 0x1F1D1A,
            puckHalo: 0xC9A9C0,
            puckHaloOpacity: 0.42,
            puckRing: 0xFFFFFF,
            puckCore: 0x7D4470,
            outlineWidth: 10.5,
            targetRamp: [0x8C8273, 0x56633F, 0x7D4470, 0x8A6C30],
            powerRamp: [0xB98C33, 0x96702A, 0x9A5F88, 0x7D4470, 0x4A2443],
            paceRamp: [0x899A57, 0x748749, 0x5F713D, 0x4A5832, 0x2B3520],
            heartRateRamp: [0xB583A8, 0xA67198, 0x925582, 0x7D4470, 0x522A49],
            gradeRamp: [0x3E6470, 0x6F96A1, 0x9A9181, 0xB5872E, 0x8A4B2A]
        )

        public static let dark = Theme(
            ground: 0x171613,
            easy: 0xA39A8A,
            inTarget: 0xB6D47A,
            run: 0xB6D47A,
            over: 0xE3A6CF,
            under: 0xE9B45C,
            route: 0xB6D47A,
            casing: 0x0E0D0B,
            outline: 0xB6D47A,
            outlineOpacity: 0.16,
            chevron: 0x0E0D0B,
            planned: 0xE3D6C1,
            plannedOpacity: 0.3,
            selectedEdge: 0xE3A6CF,
            selectedCore: 0x0E0D0B,
            distanceFill: 0x171613,
            distanceRing: 0xE3D6C1,
            distanceRingOpacity: 0.45,
            distanceNumber: 0xE3D6C1,
            startFill: 0xB6D47A,
            startInk: 0x0E0D0B,
            finishFill: 0x171613,
            finishInk: 0xE3D6C1,
            puckHalo: 0xE3A6CF,
            puckHaloOpacity: 0.28,
            puckRing: 0x0E0D0B,
            puckCore: 0xE3A6CF,
            outlineWidth: 15.0,
            targetRamp: [0xA39A8A, 0xB6D47A, 0xE3A6CF, 0xE9B45C],
            powerRamp: [0x7A6431, 0xB08A3E, 0xC487B3, 0xE3A6CF, 0xF6DDEE],
            paceRamp: [0x566639, 0x73854A, 0x9DB866, 0xB6D47A, 0xE4F2C2],
            heartRateRamp: [0x825176, 0x9C6A8F, 0xC08DB3, 0xE3A6CF, 0xF8E1F0],
            gradeRamp: [0x7CC3D6, 0x4A7C8B, 0x7A7165, 0xC99A3F, 0xF2B46A]
        )

        public static let lineWidth: Double = 5.0
        public static let easyWidth: Double = 4.0
        public static let casingWidth: Double = 9.0
        public static let plannedWidth: Double = 6.0

        /// The image id of the direction chevron in the map style.
        public static let chevronImage: String = "leveret-chevron"
        /// The width and the height of the chevron image, in pixels.
        public static let chevronSize: Int = 12
        /// The alpha of each pixel of the chevron image, row by row. The image is a signed distance field.
        public static let chevronAlpha: [UInt8] = [
            52, 76, 96, 110, 115, 110, 96, 77, 57, 37, 17, 0,
            70, 97, 121, 139, 147, 139, 121, 102, 82, 62, 42, 22,
            81, 112, 141, 166, 179, 166, 146, 126, 107, 87, 67, 44,
            86, 118, 150, 182, 210, 191, 171, 151, 131, 112, 89, 63,
            83, 114, 144, 171, 191, 211, 196, 176, 156, 134, 107, 77,
            72, 100, 126, 146, 166, 186, 206, 201, 178, 148, 117, 85,
            72, 100, 126, 146, 166, 186, 206, 201, 178, 148, 117, 85,
            83, 114, 144, 171, 191, 211, 196, 176, 156, 134, 107, 77,
            86, 118, 150, 182, 210, 191, 171, 151, 131, 112, 89, 63,
            81, 112, 141, 166, 179, 166, 146, 126, 107, 87, 67, 44,
            70, 97, 121, 139, 147, 139, 121, 102, 82, 62, 42, 22,
            52, 76, 96, 110, 115, 110, 96, 77, 57, 37, 17, 0,
        ]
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
