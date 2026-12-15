// swift-tools-version: 6.2
// Pins the Swift OpenAPI Generator that writes Sources/LeveretAPI/Generated.
// The application never links this package. Run ../scripts/generate.sh.
import PackageDescription

let package = Package(
    name: "LeveretAPITools",
    platforms: [
        .macOS(.v15),
    ],
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4"),
    ]
)
