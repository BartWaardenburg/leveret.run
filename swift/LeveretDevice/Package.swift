// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "LeveretDevice",
    platforms: [
        .iOS(.v26),
        .watchOS(.v26),
        .macOS(.v26),
    ],
    products: [
        .library(name: "LeveretDevice", targets: ["LeveretDevice"]),
    ],
    dependencies: [
        .package(path: "../LeveretCore"),
    ],
    targets: [
        .target(name: "LeveretDevice", dependencies: [.product(name: "LeveretCore", package: "LeveretCore")]),
        .testTarget(
            name: "LeveretDeviceTests",
            dependencies: ["LeveretDevice", .product(name: "LeveretCore", package: "LeveretCore")]
        ),
    ]
)
