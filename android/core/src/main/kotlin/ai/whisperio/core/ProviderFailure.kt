package ai.whisperio.core

/**
 * The failures a user can act on, recognised from a stored [ProviderError] message, so the UI can
 * say what to do in the user's language. History keeps the message as text, hence no error object here.
 */
enum class ProviderFailure {
    KEY_REJECTED, NO_CREDIT, TOO_MANY_REQUESTS, SERVER_DOWN, UNREACHABLE;

    companion object {
        private val status = Regex("\\bHTTP (\\d{3})\\b")

        /** null = nothing we can explain better than the provider did. */
        fun of(message: String): ProviderFailure? {
            if (message.startsWith("Could not reach ")) return UNREACHABLE
            val code = status.find(message)?.groupValues?.get(1)?.toInt() ?: return null
            return when {
                // OpenAI reports an empty account as 429 too.
                code == 402 || message.contains("quota", ignoreCase = true) -> NO_CREDIT
                code == 401 -> KEY_REJECTED
                code == 429 -> TOO_MANY_REQUESTS
                code >= 500 -> SERVER_DOWN
                else -> null
            }
        }
    }
}
