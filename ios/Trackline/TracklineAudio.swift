import AVFoundation
import AudioToolbox

@MainActor
final class TracklineAudio {
    private let session = AVAudioSession.sharedInstance()
    private let synthesizer = AVSpeechSynthesizer()
    private var recorder: AVAudioRecorder?
    private var revision = 0

    private enum CaptureError: LocalizedError {
        case permission, recording

        var errorDescription: String? {
            switch self {
            case .permission: "Allow microphone access for Trackline in iPhone Settings."
            case .recording: "Trackline couldn’t start the microphone. Try opening it again."
            }
        }
    }

    func stop() {
        revision += 1
        recorder?.stop()
        synthesizer.stopSpeaking(at: .immediate)
        releaseAudio()
    }

    private func releaseAudio() {
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    func speak(_ text: String) async throws {
        let current = revision
        try session.setCategory(.playback, mode: .spokenAudio)
        try session.setActive(true)
        defer { if revision == current { releaseAudio() } }
        let line = AVSpeechUtterance(string: text)
        line.voice = AVSpeechSynthesisVoice(language: "en-AU")
        synthesizer.speak(line)
        while revision == current && synthesizer.isSpeaking {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    func listen() async throws -> String? {
        let current = revision
        guard await AVAudioApplication.requestRecordPermission() else { throw CaptureError.permission }
        guard revision == current else { return nil }

        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
        try session.setActive(true)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        defer {
            recorder?.stop()
            recorder = nil
            try? FileManager.default.removeItem(at: url)
            if revision == current { releaseAudio() }
        }
        let input = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 48_000
        ])
        recorder = input
        input.isMeteringEnabled = true
        guard input.record(forDuration: 18) else { throw CaptureError.recording }

        var lastSpeech: TimeInterval?
        while revision == current && input.isRecording {
            input.updateMeters()
            let elapsed = input.currentTime
            if input.averagePower(forChannel: 0) > -38 { lastSpeech = elapsed }
            if let lastSpeech, elapsed - lastSpeech >= 1.3 { break }
            if lastSpeech == nil && elapsed >= 7 { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard revision == current, lastSpeech != nil else { return nil }
        input.stop()
        return try Data(contentsOf: url).base64EncodedString()
    }
}
