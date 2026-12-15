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
        DesignTokens.Palette.deepHeather, DesignTokens.Palette.ochre,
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
