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
    targets: [
        .target(name: "LeveretDevice"),
        .testTarget(name: "LeveretDeviceTests", dependencies: ["LeveretDevice"]),
    ]
)
