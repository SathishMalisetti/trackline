import AppIntents
import Combine
import SwiftUI

extension Notification.Name {
    static let startTracklineVoice = Notification.Name("startTracklineVoice")
}

struct OpenTracklineVoice: AppIntent {
    static let title: LocalizedStringResource = "Talk to Trackline"
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @MainActor
    func perform() async throws -> some IntentResult {
        NotificationCenter.default.post(name: .startTracklineVoice, object: nil)
        return .result()
    }
}

struct TracklineShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenTracklineVoice(),
            phrases: ["Talk to \(.applicationName)"],
            shortTitle: "Talk to Trackline",
            systemImageName: "waveform"
        )
    }
}

@main
struct TracklineApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var foreground = false
    @State private var voiceRequest = 0

    var body: some Scene {
        WindowGroup {
            TracklinePage(foreground: foreground, voiceRequest: voiceRequest)
                .onChange(of: scenePhase, initial: true) { _, phase in
                    if phase == .active { foreground = true }
                    if phase == .background { foreground = false }
                }
                .onReceive(NotificationCenter.default.publisher(for: .startTracklineVoice)) { _ in
                    voiceRequest += 1
                }
        }
    }
}
