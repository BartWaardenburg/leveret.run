import SwiftUI

extension EnvironmentValues {
    /// Set to `true` while a page of the navigation stack has values that are not saved.
    @Entry var hasUnsavedValues: Binding<Bool> = .constant(false)
}

/// The navigation stack of a tab.
///
/// A second tap on the selected tab closes the pages of its stack, and the system gives no way to ask first. The tab
/// bar goes away while a page has values that are not saved, so the runner leaves with `Save` or with the back button.
struct TabStack<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var hasUnsavedValues = false

    var body: some View {
        NavigationStack { content }
            .environment(\.hasUnsavedValues, $hasUnsavedValues)
            .toolbarVisibility(hasUnsavedValues ? .hidden : .automatic, for: .tabBar)
    }
}
