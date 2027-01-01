import Testing
@testable import WhisperioKit

/// What the screens say about the audio has to be what the chain does with it.
@Suite struct AudioPrivacyTests {
    private func settings(_ order: [ProviderID], fallback: Bool = false, consent: Bool = true,
                          appleOnline: Bool = false) -> WhisperioSettings {
        WhisperioSettings(
            modelOrder: order.map { ProviderSlot(provider: $0) },
            openAIKey: "k", elevenLabsKey: "k", groqKey: "k", deepgramKey: "k",
            selfHostedURL: "https://stt.example.com/v1",
            fallbackEnabled: fallback, appleAllowOnline: appleOnline, cloudConsentGranted: consent)
    }

    // MARK: - Apple online speech

    @Test func appleSpeechIsOnDeviceOnlyWithoutItsOnlineMode() {
        var s = settings([.onDevice])
        #expect(s.dictationPrivacy == .onDevice)
        #expect(s.dictationLabel == "Apple Speech · on-device")
        #expect(s.dictationPrivacyNote == "Your audio stays on this device.")
        s.appleAllowOnline = true
        #expect(s.dictationPrivacy == .mayLeave)
        #expect(s.dictationLabel == "Apple Speech · may go online")
        #expect(s.dictationPrivacyNote == "Your audio can be sent to Apple.")
    }

    @Test func appleOnlineSpeechDoesNotMatterForWhisperOnTheDevice() {
        let s = settings([.localWhisper, .onDevice], appleOnline: true)
        #expect(s.dictationPrivacy == .onDevice)
        #expect(s.dictationLabel == "Whisper · on-device")
    }

    // MARK: - Fallbacks

    @Test func aCloudFallbackIsNotOnDevice() {
        #expect(settings([.onDevice, .groq]).dictationPrivacy == .onDevice)
        let s = settings([.onDevice, .groq, .deepgram], fallback: true)
        #expect(s.dictationPrivacy == .mayLeave)
        #expect(s.dictationLabel == "Apple Speech · may go online")
        #expect(s.dictationPrivacyNote == "Your audio can be sent to Groq and Deepgram.")
    }

    @Test func aFallbackThatCannotRunChangesNothing() {
        #expect(settings([.onDevice, .mistral], fallback: true).dictationPrivacy == .onDevice)            // no key
        #expect(settings([.onDevice, .groq], fallback: true, consent: false).dictationPrivacy == .onDevice)
    }

    @Test func theEngineInTheLabelIsTheOneThatRuns() {
        #expect(settings([.groq]).dictationLabel == "Groq · cloud")
        #expect(settings([.groq]).dictationPrivacyNote == "Your audio is sent to Groq.")
        // Without consent Apple Speech steps in, and the screen has to say so.
        #expect(settings([.groq], consent: false).dictationLabel == "Apple Speech · on-device")
        #expect(settings([.groq], consent: false, appleOnline: true).dictationPrivacy == .mayLeave)
        // The chain passes over an engine without a key.
        #expect(settings([.mistral, .groq], fallback: true).dictationLabel == "Groq · cloud")
        // Nothing is ready: the chain asks the first one, which explains what is missing.
        #expect(settings([.mistral]).dictationEngines == [.mistral])
    }

    // MARK: - The user's own server

    @Test(arguments: [true, false])
    func theOwnServerRunsWithoutTheCloudConsent(_ consent: Bool) {
        let s = settings([.selfHosted, .groq], consent: consent)
        #expect(s.dictationSlots.map(\.provider) == [.selfHosted])
        #expect(s.dictationPrivacy == .ownServer)
        #expect(s.dictationLabel == "Self-hosted · your server")
        #expect(s.dictationPrivacyNote == "Your audio is sent to your server.")
    }

    @Test func theOwnServerIsNotACloudConsentForTheOthers() {
        let s = settings([.selfHosted, .groq, .onDevice], fallback: true, consent: false)
        #expect(s.dictationSlots.map(\.provider) == [.selfHosted, .onDevice])
        #expect(s.dictationPrivacy == .ownServer)
        #expect(settings([.selfHosted, .groq], fallback: true).dictationPrivacy == .cloud)
    }

    @Test func onlyEnginesOfOtherCompaniesNeedTheConsent() {
        let s = WhisperioSettings()
        #expect(ProviderID.allCases.filter { !s.needsCloudConsent($0) } == ProviderID.allCases.filter {
            [.onDevice, .localWhisper, .selfHosted].contains($0)
        })
    }

    // MARK: - The consent

    @Test func theConsentNamesEveryEngineItCovers() {
        let s = settings([.onDevice, .groq], consent: false)
        // Keys outside the model order count too: "Retranscribe" can use them.
        #expect(Set(s.consentRecipients(asking: .mistral)) == ["Mistral", "OpenAI", "ElevenLabs", "Groq", "Deepgram"])
        #expect(s.consentRecipients(asking: .mistral).first == "Mistral")
        #expect(s.consentRecipients(asking: .groq).filter { $0 == "Groq" }.count == 1)
        for name in s.consentRecipients(asking: .mistral) { #expect(s.consentText(asking: .mistral).contains(name)) }
        #expect(s.consentText(asking: .mistral).contains("any other one you add a key for later"))
        #expect(WhisperioSettings().consentRecipients().isEmpty)
    }

    @Test func anotherAddressForOpenAIIsNamedAsThatServer() {
        var s = settings([.openAI])
        #expect(s.dictationPrivacyNote == "Your audio is sent to OpenAI.")
        s.openAIBaseURL = "https://proxy.example.com/v1"
        s.openAIKeyForServer = "k"
        #expect(s.dictationPrivacyNote == "Your audio is sent to proxy.example.com.")
        #expect(s.consentRecipients(asking: .openAI).first == "proxy.example.com")
        s.openAIBaseURL = "https://api.openai.com/v1"
        s.openAIKeyForServer = "k"
        #expect(s.dictationPrivacyNote == "Your audio is sent to OpenAI.")
    }

    @Test func namesReadLikeASentence() {
        #expect(WhisperioSettings.list([]) == "")
        #expect(WhisperioSettings.list(["A"]) == "A")
        #expect(WhisperioSettings.list(["A", "B"]) == "A and B")
        #expect(WhisperioSettings.list(["A", "B", "C"]) == "A, B and C")
    }
}
