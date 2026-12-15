import SwiftUI

/// The entry point of the phone application.
@main
struct LeveretApp: App {
    var body: some Scene {
        WindowGroup {
            HomeView()
        }
    }
}

/// The first screen of the phone application. It shows an empty run list.
struct HomeView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text("Leveret")
                .font(Tokens.Font.display(size: 40))
                .foregroundStyle(Tokens.Colour.ink)
            Text("No runs yet")
                .font(Tokens.Font.interface(size: 17))
                .foregroundStyle(Tokens.Colour.olive)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Tokens.Colour.sand)
    }
}

#Preview {
    HomeView()
}
