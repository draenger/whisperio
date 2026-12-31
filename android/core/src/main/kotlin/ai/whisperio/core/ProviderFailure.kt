package ai.whisperio.core

/**
 * The failures a user can act on, recognised from a stored [ProviderError] message, so the UI can
 * say what to do in the user's language. History keeps the message as text, hence no error object here.
 */
enum class ProviderFailure {
    KEY_REJECTED, NO_CREDIT, NO_ACCESS, NOT_FOUND, TOO_LARGE, TOO_MANY_REQUESTS, REJECTED, SERVER_DOWN, BAD_ANSWER,
    UNREACHABLE,

    /** The same two for the user's own server, where "try later" and "check your internet" would be wrong advice. */
    OWN_SERVER_FAILED, OWN_SERVER_UNREACHABLE;

    companion object {
        private val status = Regex("\\bHTTP (\\d{3})\\b")
        private val quota = Regex("\\bquota\\b", RegexOption.IGNORE_CASE)
        private val retryAfter = Regex("\\(retry after (\\d+) s\\)$")
        private val badAnswer = Regex("^Unexpected response from |^\\S.* returned no (transcript|upload URL|job id)\\.$")
        private val ownServer = ProviderId.SELFHOSTED.displayName

        /** null = nothing we can explain better than the provider did. */
        fun of(message: String): ProviderFailure? {
            if (message.startsWith("Could not reach $ownServer:")) return OWN_SERVER_UNREACHABLE
            if (message.startsWith("Could not reach ")) return UNREACHABLE
            if (badAnswer.containsMatchIn(message)) return BAD_ANSWER
            if (message.endsWith("timed out waiting for the transcript.")) return SERVER_DOWN
            val code = status.find(message)?.groupValues?.get(1)?.toInt() ?: return null
            return when {
                // OpenAI reports an empty account as 429 too, ElevenLabs as 401.
                code == 402 || (code in setOf(401, 403, 429) && quota.containsMatchIn(message.replace('_', ' '))) -> NO_CREDIT
                code == 401 -> KEY_REJECTED
                code == 403 -> NO_ACCESS
                code == 404 -> NOT_FOUND
                code == 413 -> TOO_LARGE
                code == 429 -> TOO_MANY_REQUESTS
                code == 408 || code >= 500 -> if (message.startsWith("$ownServer error")) OWN_SERVER_FAILED else SERVER_DOWN
                else -> REJECTED
            }
        }

        /** How long the provider asked to wait, when it said so. */
        fun retryAfterSeconds(message: String): Int? = retryAfter.find(message)?.groupValues?.get(1)?.toIntOrNull()
    }
}
