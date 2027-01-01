import Foundation

/// Every OpenAI model the app names, in one place: when OpenAI retires one, change it here.
/// Dates and replacements: https://developers.openai.com/api/docs/deprecations (read on 2027-01-01).
public enum OpenAIModels {
    /// Rewrites, commands and summaries.
    public static let text = "gpt-6-luna"
    public static let textName = "GPT-6 Luna"

    public static let speech = "gpt-transcribe"
    public static let speechPerMinuteUSD = 0.0045
    /// Used once when the new one is refused, as long as it exists.
    public static let oldSpeech = "gpt-4o-transcribe"
    /// The only one that tells speakers apart. OpenAI names no replacement.
    public static let speakers = "gpt-4o-transcribe-diarize"
    /// 2027-02-26, the day both of these are switched off.
    public static let oldSpeechEnds = Date(timeIntervalSince1970: 1_803_600_000)

    /// What a server with the same interface at another address is asked for when no model is set.
    private static let textElsewhere = "gpt-4o-mini"
    private static let speechElsewhere = "whisper-1"

    /// What can be picked. Another server may know only the old names.
    public static func textChoices(at baseURL: String) -> [String] {
        isOpenAI(baseURL) ? [text] : [textElsewhere, "gpt-4o", "gpt-4.1-mini", text]
    }

    /// Gone already, or on 2027-01-14, and their dated names.
    private static let retiredText = #"^(gpt-4o(-mini)?|gpt-4\.1(-mini|-nano)?|gpt-5(-mini|-nano)?|gpt-4-turbo|gpt-3\.5-turbo|o3-mini|o4-mini)(-\d{4}-\d\d-\d\d)?$"#
    private static let retiredSpeech = #"^(whisper-1|gpt-4o(-mini)?-transcribe(-diarize)?)(-\d{4}-\d\d-\d\d)?$"#

    /// OpenAI itself, not another server the user entered.
    public static func isOpenAI(_ baseURL: String) -> Bool {
        let address = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return address.isEmpty || URL(string: address)?.host?.lowercased() == "api.openai.com"
    }

    /// The model to ask for: the saved one, its replacement when OpenAI retires it, or the default.
    /// On another server the same name may mean something else, so there it stays.
    public static func currentText(_ saved: String, at baseURL: String) -> String {
        current(saved, at: baseURL, retired: retiredText, new: text, elsewhere: textElsewhere)
    }

    public static func currentSpeech(_ saved: String, at baseURL: String) -> String {
        current(saved, at: baseURL, retired: retiredSpeech, new: speech, elsewhere: speechElsewhere)
    }

    private static func current(_ saved: String, at baseURL: String, retired: String, new: String, elsewhere: String) -> String {
        let model = saved.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isOpenAI(baseURL) else { return model.isEmpty ? elsewhere : model }
        return model.isEmpty || model.range(of: retired, options: .regularExpression) != nil ? new : model
    }

    /// An answer that means: there is no such model for this key.
    public static func isMissing(status: Int, body: Data) -> Bool {
        status == 404 || String(decoding: body, as: UTF8.self).contains("model_not_found")
    }
}
