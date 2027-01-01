package ai.whisperio.core

/**
 * The failures a user can act on, recognised from a stored [ProviderError] message, so the UI can
 * say what to do in the user's language. History keeps the message as text, hence no error object here.
 */
enum class ProviderFailure {
    KEY_REJECTED, NO_CREDIT, LIMIT, NO_ACCESS, NOT_FOUND, TOO_LARGE, TOO_MANY_REQUESTS, REJECTED, SERVER_DOWN, BAD_ANSWER,
    UNREACHABLE,

    /** The user's own server, where "try later" and "check your internet" would be wrong advice. */
    OWN_SERVER_FAILED, OWN_SERVER_UNREACHABLE, OWN_SERVER_BAD_ANSWER, OWN_SERVER_KEY_REJECTED;

    companion object {
        private val status = Regex("\\bHTTP (\\d{3})\\b")
        /** Only words that cannot mean anything but money. Everything less clear is [LIMIT]: say less, never guess. */
        private val emptyAccount = Regex(
            "insufficient[ _]quota|quota_exceeded|exceed(s|ed) your (current )?quota|out of credits?|" +
                "insufficient (credits?|balance|funds)|not (have )?enough (credits?|funds)|check your billing|billing hard limit|balance is negative",
            RegexOption.IGNORE_CASE,
        )

        /** A limit that refills by itself is not an empty account. */
        private val rateLimit = Regex("(per|this) (second|minute|hour|day)|requests? limit|rate limit", RegexOption.IGNORE_CASE)
        private val someLimit = Regex("quotas?(?![a-z])", RegexOption.IGNORE_CASE)
        /** A refusal about the model, not about the recording: sending the same again cannot help. */
        private val unknownModel = Regex("(invalid|unknown|unsupported|deprecated) model|model .{0,80}(not exist|not found|not supported|deprecated|decommissioned|retired)", RegexOption.IGNORE_CASE)
        private val retryAfter = Regex("\\(retry after (\\d+) s\\)$")
        private val badAnswer = Regex("^Unexpected response from |^\\S.* returned no (transcript|upload URL|job id)\\.$")
        private val ownServer = ProviderId.SELFHOSTED.displayName

        /** null = nothing we can explain better than the provider did. */
        fun of(message: String): ProviderFailure? {
            if (message.startsWith("Could not reach $ownServer:")) return OWN_SERVER_UNREACHABLE
            if (message.startsWith("Could not reach ")) return UNREACHABLE
            if (badAnswer.containsMatchIn(message)) {
                // Usually a web page: something else answers at that address.
                return if (message.startsWith("Unexpected response from $ownServer") || message.startsWith("$ownServer returned")) OWN_SERVER_BAD_ANSWER
                else BAD_ANSWER
            }
            if (message.endsWith("timed out waiting for the transcript.")) return SERVER_DOWN
            // The second form is what versions before this check stored in the history.
            if (message.endsWith(" key has characters that cannot be sent.") || message.startsWith("Unexpected char 0x")) return KEY_REJECTED
            if (message.startsWith("AssemblyAI failed:")) return REJECTED
            if (" URL rejected: " in message) return NOT_FOUND
            val code = status.find(message)?.groupValues?.get(1)?.toInt() ?: return null
            return when {
                // OpenAI reports an empty account as 429 too, ElevenLabs as 401.
                code == 402 || (code in setOf(400, 401, 403, 429) && isEmptyAccount(message)) -> NO_CREDIT
                code == 429 && (rateLimit.containsMatchIn(message) || retryAfterSeconds(message) != null) -> TOO_MANY_REQUESTS
                code in setOf(401, 403, 429) && someLimit.containsMatchIn(message) -> LIMIT
                code == 401 -> if (message.startsWith("$ownServer error")) OWN_SERVER_KEY_REJECTED else KEY_REJECTED
                code == 403 -> NO_ACCESS
                code == 404 || (code == 400 && unknownModel.containsMatchIn(message)) -> NOT_FOUND
                code == 413 -> TOO_LARGE
                code == 429 -> TOO_MANY_REQUESTS
                code == 408 || code >= 500 -> if (message.startsWith("$ownServer error")) OWN_SERVER_FAILED else SERVER_DOWN
                else -> REJECTED
            }
        }

        private fun isEmptyAccount(message: String) = emptyAccount.containsMatchIn(message) && !rateLimit.containsMatchIn(message)

        /** How long the provider asked to wait, when it said so. */
        fun retryAfterSeconds(message: String): Int? = retryAfter.find(message)?.groupValues?.get(1)?.toIntOrNull()
    }
}
