import Foundation
import Security

/// Minimal Keychain wrapper for BYO API secrets that must never sit in `UserDefaults`
/// (which is unencrypted and included in plaintext device backups).
///
/// Items are `kSecClassGenericPassword`, accessibility
/// `WhenUnlockedThisDeviceOnly` — hardware-encrypted, not synced to iCloud, and excluded
/// from unencrypted iTunes/Finder backups. Used for every BYO secret in `WhisperioSettings`
/// (see `WhisperioSettings.secretFields` — the single list SettingsStore persists through).
public enum Keychain {
    public enum Item: String, Sendable {
        case openAIKey = "whisperio.key.openai"
        case elevenLabsKey = "whisperio.key.elevenlabs"
        case groqKey = "whisperio.key.groq"
        case deepgramKey = "whisperio.key.deepgram"
        case assemblyAIKey = "whisperio.key.assemblyai"
        case mistralKey = "whisperio.key.mistral"
        case githubToken = "whisperio.key.github"
        case replicateKey = "whisperio.key.replicate"
        case selfHostedKey = "whisperio.key.selfhosted"
    }

    private static let service = "ai.whisperio.mobile.secrets"

    private static func base(_ item: Item) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
        ]
    }

    /// Store (or replace) a secret. Passing an empty string removes the item — an empty key
    /// means "no secret", so there's nothing to protect.
    @discardableResult
    public static func set(_ value: String, for item: Item) -> Bool {
        guard !value.isEmpty, let data = value.data(using: .utf8) else { return remove(item) }
        // Not "delete, then add": when the second step fails, the old secret would be gone too.
        let updated = SecItemUpdate(base(item) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        guard updated == errSecItemNotFound else { return updated == errSecSuccess }
        var add = base(item)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    public enum Stored: Equatable, Sendable {
        case value(String)
        case absent
        /// There may be one, but the Keychain does not give it now, for example while the phone is locked.
        case unreadable
    }

    public static func read(_ item: Item) -> Stored {
        var q = base(item)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return .absent }
        guard status == errSecSuccess, let data = out as? Data, let s = String(data: data, encoding: .utf8) else { return .unreadable }
        return .value(s)
    }

    @discardableResult
    public static func remove(_ item: Item) -> Bool {
        let st = SecItemDelete(base(item) as CFDictionary)
        return st == errSecSuccess || st == errSecItemNotFound
    }
}
