import SwiftUI
import WebKit

struct TracklinePage: UIViewRepresentable {
    let foreground: Bool
    let voiceRequest: Int

    // The audio bridge is available only to Trackline's main frame at this origin.
    private static let site = URL(string: "https://victorious-field-093009200.7.azurestaticapps.net/")!
    private static let bridgeName = "tracklineVoice"

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.addScriptMessageHandler(
            context.coordinator, contentWorld: .page, name: Self.bridgeName
        )
        let page = WKWebView(frame: .zero, configuration: configuration)
        page.navigationDelegate = context.coordinator
        page.uiDelegate = context.coordinator
        context.coordinator.page = page
        page.load(URLRequest(url: Self.site))
        return page
    }

    func updateUIView(_ page: WKWebView, context: Context) {
        context.coordinator.update(foreground: foreground, voiceRequest: voiceRequest)
    }

    static func dismantleUIView(_ page: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
        page.configuration.userContentController.removeScriptMessageHandler(forName: bridgeName, contentWorld: .page)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        weak var page: WKWebView?
        private let voice = TracklineAudio()
        private var foreground = false
        private var voiceRequest = 0
        private var ready = false
        private var audioBusy = false

        func update(foreground: Bool, voiceRequest: Int) {
            guard self.foreground != foreground || self.voiceRequest != voiceRequest else { return }
            self.foreground = foreground
            self.voiceRequest = voiceRequest
            if foreground { startWhenReady() } else { stop() }
        }

        func stop() {
            voice.stop()
            page?.evaluateJavaScript("window.tracklineVoiceAssistant?.deactivate()")
        }

        private func startWhenReady() {
            guard ready, foreground else { return }
            page?.evaluateJavaScript("window.tracklineVoiceAssistant?.activate()")
        }

        private func trusted(_ url: URL?) -> Bool {
            url?.scheme == "https" && url?.host == TracklinePage.site.host && (url?.port ?? 443) == 443
        }

        private func trusted(_ origin: WKSecurityOrigin) -> Bool {
            origin.protocol == "https" && origin.host == TracklinePage.site.host && [0, 443].contains(origin.port)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            if trusted(action.request.url) {
                if action.targetFrame == nil { webView.load(action.request) }
                decisionHandler(action.targetFrame == nil ? .cancel : .allow)
                return
            }
            if action.navigationType == .linkActivated, let url = action.request.url, url.scheme == "https" {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            ready = false
            voice.stop()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = trusted(webView.url)
            startWhenReady()
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
            decisionHandler(trusted(origin) && frame.isMainFrame && type == .microphone ? .prompt : .deny)
        }

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage,
                                   replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, trusted(message.frameInfo.securityOrigin),
                  let payload = message.body as? [String: Any], let action = payload["action"] as? String else {
                replyHandler(nil, "Trackline voice is unavailable on this page.")
                return
            }
            if action == "stop" {
                voice.stop()
                replyHandler(NSNull(), nil)
                return
            }
            guard foreground, ready, !audioBusy else {
                replyHandler(nil, "Trackline voice is busy or paused.")
                return
            }
            audioBusy = true
            Task { @MainActor in
                defer { audioBusy = false }
                do {
                    switch action {
                    case "speak":
                        guard let text = payload["text"] as? String, !text.isEmpty, text.count <= 1_000 else {
                            replyHandler(nil, "The spoken reply is unavailable.")
                            return
                        }
                        try await voice.speak(text)
                        replyHandler(NSNull(), nil)
                    case "listen":
                        if let audio = try await voice.listen() {
                            replyHandler(audio, nil)
                        } else {
                            replyHandler(NSNull(), nil)
                        }
                    default:
                        replyHandler(nil, "This voice action is unavailable.")
                    }
                } catch {
                    replyHandler(nil, error.localizedDescription)
                }
            }
        }
    }
}
