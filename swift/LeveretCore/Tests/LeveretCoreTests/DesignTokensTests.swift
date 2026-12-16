import LeveretCore
import Testing

@Test func paletteHoldsTheReedRhythmColours() {
    #expect(DesignTokens.Palette.sand == 0xF7EFE2)
    #expect(DesignTokens.Palette.olive == 0x56633F)
    #expect(DesignTokens.Palette.heather == 0xC9A9C0)
}

@Test func familyFieldsComeFromThePalette() {
    let palette: Set<UInt32> = [
        DesignTokens.Palette.sand, DesignTokens.Palette.paper, DesignTokens.Palette.ink,
        DesignTokens.Palette.muted, DesignTokens.Palette.line, DesignTokens.Palette.olive,
        DesignTokens.Palette.deepOlive, DesignTokens.Palette.heather,
        DesignTokens.Palette.deepHeather, DesignTokens.Palette.ochre, DesignTokens.Palette.wheat,
    ]
    let fields = [
        DesignTokens.FamilyField.easy, DesignTokens.FamilyField.reps, DesignTokens.FamilyField.long,
        DesignTokens.FamilyField.steadyHard, DesignTokens.FamilyField.test,
    ]
    #expect(fields.allSatisfy { palette.contains($0) })
    #expect(Set(fields).count == fields.count)
}

@Test func spacingScaleAscends() {
    let scale = [
        DesignTokens.Spacing.none, DesignTokens.Spacing.xxs, DesignTokens.Spacing.xs,
        DesignTokens.Spacing.sm, DesignTokens.Spacing.md, DesignTokens.Spacing.lg,
        DesignTokens.Spacing.xl, DesignTokens.Spacing.xxl,
    ]
    #expect(scale == scale.sorted())
}

@Test func watchPaletteHoldsTheLuminousColours() {
    #expect(DesignTokens.Watch.ground == 0x000000)
    #expect(DesignTokens.Watch.inTarget == 0xB6D47A)
    #expect(DesignTokens.Watch.over == 0xE3A6CF)
    #expect(DesignTokens.Watch.under == 0xE9B45C)
    #expect(DesignTokens.Watch.label == 0xE3D6C1)
}

@Test func watchStripUsesTheZoneColours() {
    let zones: Set<UInt32> = [
        DesignTokens.Watch.inTarget, DesignTokens.Watch.over,
        DesignTokens.Watch.under, DesignTokens.Watch.label,
    ]
    let blocks = [
        DesignTokens.WatchStepKind.warmUp, DesignTokens.WatchStepKind.work,
        DesignTokens.WatchStepKind.recovery, DesignTokens.WatchStepKind.coolDown,
    ]
    #expect(blocks.allSatisfy { zones.contains($0) })
    #expect(DesignTokens.WatchStepKind.work == DesignTokens.Watch.inTarget)
}
