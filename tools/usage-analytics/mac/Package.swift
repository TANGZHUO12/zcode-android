// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ZCodeUsage",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "ZCodeUsage", targets: ["ZCodeUsage"]),
        .executable(name: "ZCodeUsageWidget", targets: ["ZCodeUsageWidget"]),
    ],
    targets: [
        .target(name: "UsageCore"),
        .executableTarget(name: "ZCodeUsage", dependencies: ["UsageCore"]),
        .executableTarget(
            name: "ZCodeUsageWidget",
            dependencies: ["UsageCore"],
            swiftSettings: [.unsafeFlags(["-application-extension"])],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_NSExtensionMain"])]
        ),
        .testTarget(name: "UsageCoreTests", dependencies: ["UsageCore"]),
    ]
)
