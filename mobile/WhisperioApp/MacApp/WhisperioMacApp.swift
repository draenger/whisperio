#if os(macOS)
import SwiftUI
import AppKit
import WhisperioKit

// Native macOS entry point. The Mac app renders the SHARED iPad UI (`iPadSplitView`) by
// compiling the iOS `Sources/WhisperioApp/` sources into this target — same views, same
// design language as iPad. macOS-unavailable files (watch / widget / keyboard / AppIntents
// providers / the iOS @main) are excluded via the target's build-file exception set; the
// remaining scattered iOS-only API is `#if os(iOS)`-gated inside the shared files.
//
// The canonical teal identity rides on `\.wz = .rezmeTheme` (the shared Theme.swift owns the
// `WZTheme` / `\.wz` environment). Default window ~1100x760 so the split view breathes.
@main
struct WhisperioMacApp: App {
    init() {
        // macOS has no UIAppFonts — the generated Info.plist never registers the bundled
        // Space Grotesk / IBM Plex / JetBrains Mono files, so every WZFont .custom(...) was
        // silently falling back to the system font (wrong metrics → mis-sized buttons and
        // titles across the whole Mac app). Register them explicitly at launch.
        for url in Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? [] {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }

        // Global-hotkey dictation (native port of desktop's hotkeyManager.ts): wire the
        // hotkey→session→overlay→auto-paste pipeline once at launch. No Accessibility prompt
        // here — that's only shown the first time a session actually tries to auto-paste.
        HotkeyCenter.shared.handler = { action in
            MacDictationSession.shared.handle(action)
        }
        HotkeyCenter.shared.registerAll()
        MacAutoPaste.ensureAccessibility(prompt: false)

        // Crash-loop breaker bookkeeping (see LaunchSentinel), mirroring the iOS delegate:
        // this launch counts as survived once it outlives the CloudKit-setup trap window…
        Task {
            try? await Task.sleep(for: .seconds(LaunchSentinel.survivalSeconds))
            LaunchSentinel.markAlive()
        }
        // …or quits gracefully first (⌘Q seconds after launch is a user choice, not a crash —
        // without this it would count toward the breaker's early-death streak).
        terminateObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: .main
        ) { _ in
            MainActor.assumeIsolated { LaunchSentinel.markAlive() }
        }
    }

    // Retained token for the willTerminate observer above. Kept for the process's lifetime.
    private let terminateObserver: NSObjectProtocol
    // Real, persisted stores so the Journal tab is live (store-backed digests over real notes),
    // not sample data. `wzLiveJournal` flips iPadSplitView's Journal onto JournalView/DigestDayView.
    @StateObject private var settings = SettingsStore()
    @StateObject private var recordings = RecordingsStore()
    @StateObject private var digests = DigestStore()
    // Required by DigestPromptEditorView (@EnvironmentObject), reachable from both scenes via
    // SplitSettingsSheet's "Categorization prompts" route — same store the iOS root injects.
    @StateObject private var digestPrompts = DigestPromptStore()
    // On-device Whisper (WhisperKit) download/model state — same singleton the iOS entry
    // point injects, so Mac's ModelsView sees the real, shared on-disk state too.
    @StateObject private var localWhisperModels = LocalWhisperModelManager.shared

    var body: some Scene {
        WindowGroup("Whisperio") {
            // Theme comes from iPadSplitView itself (persisted "wz.split.dark" @AppStorage →
            // .environment(\.wz, ...)) so Settings' Dark-mode toggle really re-themes the app —
            // a hardcoded .rezmeTheme here would freeze it dark.
            iPadSplitView()
                .environment(\.wzLiveJournal, true)
                .modifier(DeletionCare())
                .environmentObject(settings)
                .environmentObject(recordings)
                .environmentObject(digests)
                .environmentObject(digestPrompts)
                .environmentObject(localWhisperModels)
                .frame(minWidth: 820, minHeight: 560)
                .task {
                    // Register for remote (silent) push so NSPersistentCloudKitContainer gets an
                    // APNs device token and can receive the CloudKit "database changed" push that
                    // drives background sync (pairs with the aps-environment entitlement on the
                    // Mac target). Unlike iOS, macOS apps are not suspended in the background, so
                    // there is no `UIBackgroundModes` key for macOS — that Info.plist key only
                    // exists on iOS/iPadOS/tvOS and is not read on this platform. The Mac target
                    // intentionally has no such entry in project.pbxproj; registering for remote
                    // notifications here is sufficient for a running (or launched-at-login) Mac
                    // app to receive the silent push while it's up.
                    NSApplication.shared.registerForRemoteNotifications()
                    #if DEBUG
                    seedCloudKitSchema()
                    #endif
                }
        }
        .defaultSize(width: 1100, height: 760)

        // Native macOS Settings window (⌘,) — full wz-shell.jsx sidebar shell (wz-shell-SPEC.md),
        // replacing the minimal MacGeneralSettingsView stub. Same stores the main window uses so
        // Providers/Audio/Recordings tabs (MacSettingsTabs2.swift) see live, persisted state.
        Settings {
            MacSettingsShell()
                .environmentObject(settings)
                .environmentObject(recordings)
                .environmentObject(digests)
                .environmentObject(digestPrompts)
                .environmentObject(localWhisperModels)
        }
        .defaultSize(width: 760, height: 780)

        // Menu-bar affordance for the global-hotkey dictation flow — lets a user without a
        // memorized shortcut still start/stop dictation, jump to the main window, or Settings.
        MenuBarExtra("Whisperio", systemImage: "waveform") {
            Button("Dictate  \(HotkeyCenter.shared.combo(for: .dictation)?.display ?? "")") {
                MacDictationSession.shared.handle(.dictation)
            }
            Button("Open Whisperio") {
                NSApp.activate(ignoringOtherApps: true)
                for window in NSApp.windows where window.isVisible || !window.isMiniaturized {
                    window.makeKeyAndOrderFront(nil)
                }
            }
            SettingsLink { Text("Settings…") }
            Divider()
            Button("Quit Whisperio") {
                NSApp.terminate(nil)
            }
        }
        .menuBarExtraStyle(.menu)
    }

#if DEBUG
    /// One-time explicit CloudKit schema creation via `initializeCloudKitSchema(options:)`,
    /// covering both `RecordingEntity` and `DigestEntity`, in the DEVELOPMENT environment. Run
    /// this Debug build once on a Mac signed into iCloud, then Deploy Schema Changes to
    /// Production in the CloudKit Console. No-ops after the first run. Never ships (#if DEBUG).
    @MainActor private func seedCloudKitSchema() {
        let key = "wz.cloudkit.schema.seeded"
        guard !UserDefaults.standard.bool(forKey: key) else { return }
        do {
            try WhisperioCloudKit.initializeSchemaForDevelopment()
            UserDefaults.standard.set(true, forKey: key)
            NSLog("[Whisperio] CloudKit schema initialized (RecordingEntity + DigestEntity) — check CloudKit Console (Development).")
        } catch {
            NSLog("[Whisperio] CloudKit schema initialization failed: \(error)")
        }
    }
#endif
}
#endif
