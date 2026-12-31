package ai.whisperio.android.settings

import ai.whisperio.android.di.KeyChecker
import ai.whisperio.android.security.SecretStore
import ai.whisperio.core.KeyValidation
import ai.whisperio.core.ProviderId
import ai.whisperio.core.isSendableKey

/** Outcome of a paste-and-check, in UI terms. */
sealed interface KeyUi {
    data object Idle : KeyUi
    data object Validating : KeyUi
    data class Valid(val serverOnly: Boolean = false) : KeyUi
    data object Invalid : KeyUi

    /** Nothing stored to re-check (never set, or wiped as unreadable): the user must paste the key again. */
    data object Missing : KeyUi

    /** The key has a character no provider or server can receive, such as a letter with an accent. */
    data object BadCharacters : KeyUi

    data class Network(val message: String) : KeyUi
    data class Unexpected(val status: Int) : KeyUi
    data class InvalidUrl(val message: String) : KeyUi
}

/**
 * "A key is saved only after it validates" (CONTRACT 4.2). The key and URL are written only on [KeyValidation.Valid].
 */
class KeyEnrollment(
    private val checker: KeyChecker,
    private val secrets: SecretStore,
    private val settings: SettingsRepository,
) {
    suspend fun validateAndSave(id: ProviderId, rawKey: String, rawBaseUrl: String?): KeyUi {
        val key = rawKey.trim().ifEmpty { null }
        val url = rawBaseUrl?.trim()?.ifEmpty { null }
        // Self-hosted may run without a key; every other provider needs one.
        if (key == null && id != ProviderId.SELFHOSTED) return KeyUi.Invalid
        if (key != null && !isSendableKey(key)) return KeyUi.BadCharacters
        return when (val v = checker.validate(id, key, url)) {
            KeyValidation.Valid -> {
                if (key != null) secrets.put(id, key)
                if (id == ProviderId.OPENAI || id == ProviderId.SELFHOSTED) settings.setBaseUrl(id, url)
                KeyUi.Valid(serverOnly = id == ProviderId.SELFHOSTED && key == null)
            }
            else -> v.toKeyUi()
        }
    }

    /**
     * Re-validates the key already stored for [id] (CONTRACT 7.4). Read-only: whatever the outcome, nothing is written
     * or deleted - an invalid key is only reported.
     */
    suspend fun recheck(id: ProviderId): KeyUi {
        val key = secrets.get(id)?.trim()?.ifEmpty { null }
        if (key == null && id != ProviderId.SELFHOSTED) return KeyUi.Missing
        if (key != null && !isSendableKey(key)) return KeyUi.BadCharacters
        val url = settings.current().baseUrls[id]?.trim()?.ifEmpty { null }
        return checker.validate(id, key, url).toKeyUi(serverOnly = id == ProviderId.SELFHOSTED && key == null)
    }

    private fun KeyValidation.toKeyUi(serverOnly: Boolean = false): KeyUi = when (this) {
        KeyValidation.Valid -> KeyUi.Valid(serverOnly = serverOnly)
        KeyValidation.InvalidKey -> KeyUi.Invalid
        is KeyValidation.Unexpected -> KeyUi.Unexpected(status)
        is KeyValidation.Network -> KeyUi.Network(message)
        is KeyValidation.InvalidUrl -> KeyUi.InvalidUrl(message)
    }
}
