import SwiftUI

/// The attribution of the map data. The map shows it at the bottom right whenever it draws tiles.
struct MapAttribution: View {
    static let text = "© OpenStreetMap contributors"
    private static let copyright = URL(string: "https://www.openstreetmap.org/copyright")

    var body: some View {
        if let url = Self.copyright {
            Link(destination: url) {
                Text(Self.text)
                    .scaledFont(11)
                    .foregroundStyle(Color(uiColor: .label))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(Tokens.Colour.paper.opacity(0.8)))
            }
            .accessibilityLabel("Map data from OpenStreetMap contributors")
        }
    }
}
