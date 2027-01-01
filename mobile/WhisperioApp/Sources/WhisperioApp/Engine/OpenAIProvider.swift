import Foundation
import WhisperioKit

// Cloud transcription via OpenAI's audio/transcriptions endpoint (BYO key).
//
// Diarization: `gpt-4o-transcribe-diarize` with `response_format=diarized_json` returns a
// `segments` array (speaker letter + text + start/end seconds) alongside the flat `text` —
// folded into `SpeakerSegment`s by `OpenAISegmentMapper` (WhisperioKit, unit-tested there).
// Design promises "up to 4 speakers" for this engine (vs. ElevenLabs' up to 32), matching
// OpenAI's documented diarization ceiling.
struct OpenAIProvider: DiarizingProvider {
    let id: ProviderID = .openAI
    let apiKey: String
    let baseURL: String
    let model: String
    let language: String
    var prompt: String = ""
    var now = Date()

    var isConfigured: Bool { !apiKey.trimmingCharacters(in: .whitespaces).isEmpty }

    /// With the new model; once more with the old one when OpenAI refuses, as long as the old one exists.
    func transcribe(_ clip: AudioClip) async throws -> String {
        struct R: Decodable { let text: String }
        let wanted = OpenAIModels.currentSpeech(model, at: baseURL)
        let hasOld = OpenAIModels.isOpenAI(baseURL) && wanted == OpenAIModels.speech && now < OpenAIModels.oldSpeechEnds
        var (data, status) = try await send(clip, model: wanted, diarize: false)
        if hasOld, [400, 404].contains(status) {
            let second = try await send(clip, model: OpenAIModels.oldSpeech, diarize: false)
            // When both are refused, the first answer is about the model that stays.
            if (200..<300).contains(second.1) { (data, status) = second }
        }
        guard (200..<300).contains(status) else { throw Self.refused(status, data) }
        return try JSONDecoder().decode(R.self, from: data).text
    }

    /// Conversation mode: same endpoint with the diarizing model + `response_format=diarized_json`,
    /// folding the returned segments into per-speaker segments.
    func transcribeDiarized(_ clip: AudioClip) async throws -> DiarizedTranscription {
        struct R: Decodable {
            let text: String
            let segments: [OpenAISegmentMapper.Segment]?
        }
        let (data, status) = try await send(clip, model: OpenAIModels.speakers, diarize: true)
        guard (200..<300).contains(status) else {
            let gone = OpenAIModels.isMissing(status: status, body: data) || (status == 400 && now >= OpenAIModels.oldSpeechEnds)
            throw gone && OpenAIModels.isOpenAI(baseURL) ? Self.err(Self.noSpeakers) : Self.refused(status, data)
        }
        let r = try JSONDecoder().decode(R.self, from: data)
        let segments = OpenAISegmentMapper.segments(from: r.segments ?? [])
        return DiarizedTranscription(text: r.text, segments: segments)
    }

    /// The recording is not passed on to another engine by itself.
    static let noSpeakers = "OpenAI has no model for this key that can tell speakers apart. Add ElevenLabs, Deepgram or "
        + "AssemblyAI with its key to the model order in Settings, and take OpenAI out or move it below."

    private static func refused(_ status: Int, _ body: Data) -> NSError {
        err("OpenAI error: \(ProviderError.userMessage(status: status, body: body))")
    }

    private func send(_ clip: AudioClip, model: String, diarize: Bool) async throws -> (Data, Int) {
        let trimmedBase = baseURL.trimmingCharacters(in: .whitespaces)
        let base = trimmedBase.isEmpty ? "https://api.openai.com/v1" : trimmedBase
        // https-only (http only for loopback/private hosts); the request is built from the
        // URL the policy validated, not from a second parse of the raw string.
        let validated: URL
        switch BaseURLPolicy.validate(base) {
        case .success(let u): validated = u
        case .failure(let policyError):
            throw Self.err("OpenAI base URL rejected: \(policyError.localizedDescription)")
        }
        guard let url = URL(string: validated.absoluteString + "/audio/transcriptions") else {
            throw Self.err("Invalid OpenAI base URL.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")

        var body = MultipartBody()
        req.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
        body.field("model", model)
        if diarize {
            body.field("response_format", "diarized_json")
            // Without it OpenAI refuses everything longer than 30 seconds.
            body.field("chunking_strategy", "auto")
        }
        if language != "auto" && !language.isEmpty {
            // The new model takes a list, and refuses both fields together.
            body.field(model == OpenAIModels.speech && OpenAIModels.isOpenAI(baseURL) ? "languages[]" : "language", language)
        }
        if !prompt.trimmingCharacters(in: .whitespaces).isEmpty { body.field("prompt", prompt) }
        body.file(name: "file", filename: clip.filename,
                  contentType: "application/octet-stream", data: clip.data)
        req.httpBody = body.finalize()

        let (data, resp) = try await MultipartBody.uploadSession.data(for: req, delegate: SameServerRedirects.shared)
        guard let http = resp as? HTTPURLResponse else { throw Self.err("No response from OpenAI.") }
        if let refusal = SameServerRedirects.refusal(status: http.statusCode) { throw Self.err(refusal) }
        return (data, http.statusCode)
    }

    static func err(_ m: String) -> NSError {
        NSError(domain: "Whisperio.OpenAI", code: 1, userInfo: [NSLocalizedDescriptionKey: m])
    }
}
