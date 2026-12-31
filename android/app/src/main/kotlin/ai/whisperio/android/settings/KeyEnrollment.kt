package ai.whisperio.android.settings

import ai.whisperio.android.di.KeyChecker
import ai.whisperio.android.security.SecretStore
import ai.whisperio.core.BaseUrlPolicy
import ai.whisperio.core.BaseUrlResult
import ai.whisperio.core.KeyValidation
import ai.whisperio.core.ProviderId
import ai.whisperio.core.isSendableKey

/** Outcome of a paste-and-check, in UI terms. */
sealed interface KeyUi {
    data object Idle : KeyUi
    data object Validating : KeyUi
    /**
     * Saved. [serverOnly] = the user's own server answered; whether it looks at the key at all is not known.
     * [checked] false = it answered, but could not be checked. [answered] false = the user saved it although it did not.
     */
    data class Valid(val serverOnly: Boolean = false, val checked: Boolean = true, val answered: Boolean = true) : KeyUi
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
 * "A key is saved only after it validates" (CONTRACT 4.2). The key and URL are written only on [KeyValidation.Valid],
 * or on [KeyValidation.Unverified] from the user's own server, which may have nothing to check with. The user can also
 * save an own server that does not answer ([saveAnyway]), because it may only be switched off.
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
            KeyValidation.Valid, KeyValidation.Unverified -> {
                save(id, key, url)
                v.toKeyUi(serverOnly = id == ProviderId.SELFHOSTED)
            }
            else -> v.toKeyUi()
        }
    }

    /** Saves the user's own server without asking it. What can never work is still refused. */
    suspend fun saveAnyway(rawKey: String, rawBaseUrl: String): KeyUi {
        val key = rawKey.trim().ifEmpty { null }
        val url = rawBaseUrl.trim()
        if (key != null && !isSendableKey(key)) return KeyUi.BadCharacters
        (BaseUrlPolicy.validate(url, assumeHttpForBareHost = true) as? BaseUrlResult.Rejected)
            ?.let { return KeyUi.InvalidUrl(it.error.description) }
        save(ProviderId.SELFHOSTED, key, url)
        return KeyUi.Valid(serverOnly = true, checked = false, answered = false)
    }

    private suspend fun save(id: ProviderId, key: String?, url: String?) {
        if (key != null) secrets.put(id, key)
        if (id == ProviderId.OPENAI || id == ProviderId.SELFHOSTED) settings.setBaseUrl(id, url)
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
        return checker.validate(id, key, url).toKeyUi(serverOnly = id == ProviderId.SELFHOSTED)
    }

    private fun KeyValidation.toKeyUi(serverOnly: Boolean = false): KeyUi = when (this) {
        KeyValidation.Valid -> KeyUi.Valid(serverOnly = serverOnly)
        KeyValidation.Unverified -> KeyUi.Valid(serverOnly = serverOnly, checked = false)
        KeyValidation.InvalidKey -> KeyUi.Invalid
        is KeyValidation.Unexpected -> KeyUi.Unexpected(status)
        is KeyValidation.Network -> KeyUi.Network(message)
        is KeyValidation.InvalidUrl -> KeyUi.InvalidUrl(message)
    }
}
