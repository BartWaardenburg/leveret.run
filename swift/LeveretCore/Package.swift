// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "LeveretCore",
    products: [
        .library(name: "LeveretCore", targets: ["LeveretCore"]),
    ],
    targets: [
        .target(name: "LeveretCore"),
        .testTarget(name: "LeveretCoreTests", dependencies: ["LeveretCore"]),
    ]
)
