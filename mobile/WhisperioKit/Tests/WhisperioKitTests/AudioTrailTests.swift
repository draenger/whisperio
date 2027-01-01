import Foundation
import Testing
@testable import WhisperioKit

/// A saved note says where its audio went, and never "on-device" without knowing it.
@Suite struct AudioTrailTests {
    private func note(_ provider: ProviderID?, _ raw: String?) -> AudioTrail {
        Recording(filename: "a.m4a", duration: 1, status: .completed, provider: provider, audioWentTo: raw).audioTrail
    }

    @Test(arguments: [ProviderID.onDevice, .localWhisper, nil])
    func anOldNoteFromTheDeviceIsNotKnown(_ provider: ProviderID?) {
        let trail = note(provider, nil)
        #expect(trail.privacy == nil)
        #expect(trail.title == "Not known")
        #expect(!trail.note.contains("stayed"))
    }

    @Test func anOldNoteFromACloudEngineWentThere() {
        #expect(note(.groq, nil).privacy == .cloud)
        #expect(note(.groq, nil).note == "The audio of this note was sent to Groq.")
        #expect(note(.selfHosted, nil).privacy == .ownServer)
    }

    // An older version of the app on another device does not know the field and leaves it as it was.
    @Test func theEngineOfTheTextCountsEvenWhenTheTrailMissesIt() {
        #expect(note(.deepgram, "device").privacy == .cloud)
        #expect(note(.deepgram, "device").note == "The audio of this note was sent to Deepgram.")
    }

    @Test func saysWhatIsWrittenDown() {
        #expect(note(.onDevice, "device").title == "On-device")
        #expect(note(.onDevice, "apple-online").title == "May have gone online")
        #expect(note(.onDevice, "apple-online").note == "The audio of this note may have been sent to Apple.")
        #expect(note(.selfHosted, "selfhosted").note == "The audio of this note was sent to your server.")
        // Groq failed and the device finished: the audio was given to Groq all the same.
        #expect(note(.onDevice, "groq,device").privacy == .cloud)
        #expect(note(.onDevice, "groq,apple-online").note == "The audio of this note was sent to Groq, and may have been sent to Apple.")
        #expect(note(.groq, "selfhosted,groq").note == "The audio of this note was sent to your server and Groq.")
        #expect(note(.onDevice, "something-new").privacy == .cloud)
    }

    @Test func theSettingsDecideWhatIsWritten() {
        var s = WhisperioSettings(openAIKey: "k")
        #expect(s.audioTrail(asking: [.onDevice]).raw == "device")
        #expect(s.audioTrail(asking: [.groq, .localWhisper, .onDevice]).raw == "groq,device")
        #expect(s.audioTrail(asking: [.openAI]).raw == "openai")
        s.appleAllowOnline = true
        s.openAIBaseURL = "https://proxy.example.com/v1"
        #expect(s.audioTrail(asking: [.openAI, .onDevice]).raw == "openai-other-address,apple-online")
        #expect(note(.openAI, "openai-other-address").note == "The audio of this note was sent to the server set as the OpenAI address.")
    }

    @Test func transcribingAgainOnlyAdds() {
        #expect(AudioTrail("device").extended(with: AudioTrail("groq")).raw == "device,groq")
        #expect(AudioTrail("groq").extended(with: AudioTrail("device")).raw == "groq,device")
        #expect(AudioTrail("groq").extended(with: AudioTrail("groq")).raw == "groq")
        // Nobody knows where the first one went, so the device alone proves nothing.
        #expect(AudioTrail(nil).extended(with: AudioTrail("device")).raw == nil)
        #expect(AudioTrail(nil).extended(with: AudioTrail("groq")).raw == "groq")
    }

    @Test func theChainTellsEveryEngineItAsked() async {
        struct Engine: TranscriptionProvider {
            let id: ProviderID
            var isConfigured = true
            var works = false
            func transcribe(_ clip: AudioClip) async throws -> String {
                if works { return "words" }
                throw URLError(.timedOut)
            }
        }
        let chain = ProviderChain(providers: [Engine(id: .groq), Engine(id: .mistral, isConfigured: false),
                                              Engine(id: .deepgram), Engine(id: .onDevice, works: true), Engine(id: .openAI)])
        let result = await chain.transcribe(AudioClip(data: Data(), filename: "a.m4a", duration: 1))
        #expect(result == .success(Transcript(text: "words", provider: .onDevice, asked: [.groq, .deepgram, .onDevice])))
    }

    @Test func survivesEncoding() throws {
        let rec = Recording(filename: "a.m4a", duration: 1, provider: .onDevice, audioWentTo: "groq,device")
        #expect(try JSONDecoder().decode(Recording.self, from: JSONEncoder().encode(rec)).audioWentTo == "groq,device")
    }
}
