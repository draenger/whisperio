// swift-tools-version: 6.0
import PackageDescription

// Linux check only. run.sh copies this folder and the real sources into a temporary package, so
// nothing here is ever part of the app or of WhisperioKit.

func implicitly(_ modules: String...) -> [SwiftSetting] {
    [.unsafeFlags(modules.flatMap { ["-Xfrontend", "-import-module", "-Xfrontend", $0] })]
}

let package = Package(
    name: "LinuxCheck",
    targets: [
        .target(name: "Security", path: "Stubs/Security"),
        .target(name: "os", path: "Stubs/os"),
        .target(name: "Combine", path: "Stubs/Combine"),
        .target(name: "Speech", path: "Stubs/Speech"),
        .target(name: "WhisperKit", path: "Stubs/WhisperKit"),
        // On Linux URLSession lives in FoundationNetworking, which the sources do not import.
        .target(name: "WhisperioKit", dependencies: ["Security", "os"],
                swiftSettings: implicitly("FoundationNetworking")),
        // The app is built in Swift 5 mode (SWIFT_VERSION in the Xcode project).
        .target(name: "AppEngine", dependencies: ["WhisperioKit", "Combine", "Speech", "WhisperKit"],
                swiftSettings: implicitly("FoundationNetworking", "Combine") + [.swiftLanguageMode(.v5)]),
        .testTarget(name: "WhisperioKitTests", dependencies: ["WhisperioKit"],
                    swiftSettings: implicitly("FoundationNetworking")),
        .testTarget(name: "AppEngineTests", dependencies: ["AppEngine", "WhisperioKit", "Security"],
                    swiftSettings: implicitly("FoundationNetworking")),
    ]
)
