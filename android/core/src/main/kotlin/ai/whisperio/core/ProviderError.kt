package ai.whisperio.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.regex.Pattern

/**
 * Every failure a provider/chain can surface. Messages are user-visible and never contain an
 * API key: server text goes through [redactSecrets] and keys are only ever sent in headers.
 *
 * Formatting/redaction is a verbatim port of
 * `mobile/WhisperioKit/Sources/WhisperioKit/ProviderError.swift`.
 */
sealed class ProviderError(message: String, cause: Throwable? = null) : Exception(message, cause) {

    /** Non-2xx response. [detail] is the full redacted `HTTP <status>[: <detail>]` string (<= 200 chars). */
    class Http(
        val provider: ProviderId,
        val status: Int,
        val detail: String,
        val step: String? = null,
    ) : ProviderError("${provider.displayName}${step?.let { " $it" }.orEmpty()} error: $detail")

    /** Transport failure (offline, timeout, DNS, TLS, blocked redirect...). */
    class Network(val provider: ProviderId, val reason: String) :
        ProviderError("Could not reach ${provider.displayName}: $reason")

    /** Provider answered but the payload was unusable, or the provider reported its own failure. */
    class Failed(val provider: ProviderId, val reason: String) : ProviderError(reason)

    /** Missing key / URL. [provider] null = nothing configured at all. */
    class NotConfigured(val provider: ProviderId?) : ProviderError(
        if (provider == null) "No transcription provider is configured. Add one in Settings."
        else "${provider.displayName} is not configured. Add its ${if (provider == ProviderId.SELFHOSTED) "server URL" else "API key"} in Settings.",
    )

    /** Cloud transcription is blocked until the user grants consent (iOS consent gate). */
    class ConsentRequired : ProviderError(
        "Cloud transcription is off. Allow sending audio to your chosen provider in Settings first.",
    )

    class FileTooLarge(val limitBytes: Long) :
        ProviderError("Recording is larger than the ${limitBytes / (1024 * 1024)} MB upload limit.")

    class BaseUrlRejected(val provider: ProviderId, val reason: String) :
        ProviderError("${provider.displayName} URL rejected: $reason")

    /** Every attempted provider failed; [first] is the first failure (iOS surfaces its message). */
    class AllProvidersFailed(val first: Throwable) :
        ProviderError(
        if (first is ProviderError) first.message ?: "Unknown error"
        else redactSecrets(first.message ?: "Unknown error"),
        first,
    )

    companion object {
        const val DEFAULT_LIMIT = 200

        /** "HTTP <status>[: detail]" truncated to [limit] chars with an ellipsis. */
        fun userMessage(status: Int, body: String, limit: Int = DEFAULT_LIMIT): String {
            val detail = extractDetail(body)
            val full = if (detail.isEmpty()) "HTTP $status" else "HTTP $status: $detail"
            return truncate(full, limit)
        }

        fun userMessage(status: Int, body: ByteArray, limit: Int = DEFAULT_LIMIT): String =
            userMessage(status, body.toString(Charsets.UTF_8), limit)

        /**
         * Builds an [Http] error from a raw response body. [retryAfterSeconds] goes into the text, because the text
         * is all that reaches the UI ([ProviderFailure.retryAfterSeconds] reads it back). [sentKey] is masked
         * wherever the server repeats it.
         */
        fun http(
            provider: ProviderId,
            status: Int,
            body: String,
            step: String? = null,
            retryAfterSeconds: Int? = null,
            sentKey: String? = null,
        ): Http {
            // Masked first, while the key is still whole: later its tags or line breaks are gone.
            val detail = extractDetail(maskKey(body, sentKey))
            val text = truncate(if (detail.isEmpty()) "HTTP $status" else "HTTP $status: $detail", DEFAULT_LIMIT)
            return Http(provider, status, text + retryAfterSeconds?.let { " (retry after $it s)" }.orEmpty(), step)
        }

        /**
         * Hides [key] in every form in which a server may repeat it: in small or capital letters, encoded once or more
         * often, also when only some characters are encoded.
         */
        internal fun maskKey(text: String, key: String?): String {
            if (key.isNullOrBlank()) return text
            // Nobody reads that much, and a phone would need seconds. The end goes too: it may hold a part of the key.
            if (text.length > MASKED_LENGTH) return maskKey(text.take(MASKED_LENGTH), key).dropLast(key.length * LONGEST_FORM)
            // One to three characters also occur inside ordinary words: only the whole word is the key.
            if (key.length < 4) return compile("$WORD_START${pattern(key)}(?![\\p{L}\\p{N}])").matcher(text).replaceAll("***")
            // A pattern for thousands of characters does not compile, so a very long key is followed piece by piece.
            val pieces = key.chunked(PIECE).map { compile(pattern(it)) }
            val first = pieces[0].matcher(text)
            val out = StringBuilder()
            var end = 0
            while (first.find(end)) {
                out.append(text, end, first.start()).append("***")
                end = first.end()
                for (piece in pieces.drop(1)) {
                    val next = piece.matcher(text).region(end, text.length)
                    if (!next.lookingAt()) break
                    end = next.end()
                }
            }
            return out.append(text, end, text.length).toString()
        }

        private const val PIECE = 200
        private const val MASKED_LENGTH = 1 shl 16
        /** More characters than one character of a key takes in any of [writtenForms]. */
        private const val LONGEST_FORM = 32

        private fun compile(pattern: String): Pattern = Pattern.compile(pattern, Pattern.CASE_INSENSITIVE)

        private fun pattern(key: String): String = backslashes.split(key).map { it.map(::writtenForms).joinToString("") }
            .zip(backslashes.findAll(key).map { writtenBackslashes(it.value.length) }.toList() + "") { part, run -> part + run }
            .joinToString("")

        /** An encoded character such as "%20" or "\n" ends in a letter or digit, but is not part of the word after it. */
        private const val WORD_START =
            "(?:(?<![\\p{L}\\p{N}])|(?<=%(?:25){0,3}[0-9a-f]{2})|(?<=\\\\u00[0-9a-f]{2})|(?<=\\\\[nrtbf]))"
        private val backslashes = Regex("\\\\+")
        private val htmlNames = mapOf('&' to "amp", '<' to "lt", '>' to "gt", '"' to "quot", '\'' to "apos")

        /** One character of a key as a pattern: as it is, or as an address, HTML or JSON writes it. */
        private fun writtenForms(c: Char): String {
            val hex = "%02x".format(java.util.Locale.ROOT, c.code)
            // Every further encoding adds "25" after "%", "amp;" after "&" and doubles the backslashes.
            val html = listOfNotNull("#0{0,8}${c.code}", "#x0{0,8}$hex", htmlNames[c]).joinToString("|")
            val forms = listOfNotNull(
                "%(?:25){0,3}$hex",
                "&(?:amp;){0,3}(?:$html);",
                "\\\\{0,8}u00$hex",
                "\\+".takeIf { c == ' ' },
                // Each text must fit in one way only, or a long key that is cut short takes forever.
                if (c in "\"'/") "\\\\{0,8}$c" else Regex.escape(c.toString()),
            )
            return forms.joinToString("|", "(?:", ")")
        }

        /**
         * [count] backslashes in a row. As one pattern from the first one on, because looking for each of them, or
         * starting again at every one, would take minutes in a long text full of backslashes.
         */
        private fun writtenBackslashes(count: Int): String =
            "(?:(?<!\\\\)\\\\{$count,${count * 8}}+|(?:%(?:25){0,3}5c|&(?:amp;){0,3}(?:#0{0,8}92|#x0{0,8}5c);|\\\\{1,8}u005c){$count})"

        internal fun extractDetail(body: String): String {
            val trimmed = body.take(8192).trim()
            if (trimmed.isEmpty()) return ""
            val json = try { Json.parseToJsonElement(trimmed) } catch (_: Exception) { null }
            val msg = json?.let(::jsonMessage)
            if (!msg.isNullOrEmpty()) return clean(msg)
            // JSON without a known message field: the status says enough, never show the raw payload.
            if (json is JsonObject || trimmed.startsWith("{") || trimmed.startsWith("[")) return ""
            return clean(trimmed)
        }

        private fun jsonMessage(el: kotlinx.serialization.json.JsonElement): String? {
            val dict = el as? JsonObject ?: return null
            val err = dict["error"]
            if (err is JsonObject) (err["message"] as? JsonPrimitive)?.takeIf { it.isString }?.let { return it.content }
            if (err is JsonPrimitive && err.isString) return err.content
            // ElevenLabs nests its text in "detail", Deepgram calls it "err_msg".
            ((dict["detail"] as? JsonObject)?.get("message") as? JsonPrimitive)?.takeIf { it.isString }?.let { return it.content }
            for (key in listOf("message", "detail", "err_msg")) {
                (dict[key] as? JsonPrimitive)?.takeIf { it.isString }?.let { return it.content }
            }
            return null
        }

        private val scriptStyle = Regex("(?is)<(script|style)[^>]*>.*?</\\1>")
        private val blockClose = Regex("(?i)<br\\s*/?>|</(p|div|h[1-6]|li|tr)>")
        private val anyTag = Regex("<[^>]*>")
        private val newline = Regex("[\\n\\r\\u000B\\u000C\\u0085\\u2028\\u2029]")
        private val spaces = Regex("(?U)\\s+")
        private val schemeCred = Regex("(?iU)\\b(bearer|token|basic)\\s+\\S+")
        private val keyedCred =
            Regex("(?i)(api[-_]?key|xi-api-key|authorization)([\"']?\\s*[:=]\\s*[\"']?)[^\\s\"',}]+")
        private val vendorKey = Regex("(?U)\\b(sk|gsk|xi|r8|aai)[-_][A-Za-z0-9_\\-]{8,}")
        private val longToken = Regex("(?U)\\b[A-Za-z0-9_\\-]{32,}\\b")

        /** Drops script/style blocks and tags, keeps the first non-empty line, redacts credentials. */
        private fun clean(s: String): String {
            var t = s
            t = scriptStyle.replace(t, " ")
            t = blockClose.replace(t, "\n")
            t = anyTag.replace(t, " ")
            val firstLine = t.split(newline).map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: ""
            return redactSecrets(spaces.replace(firstLine, " "))
        }

        /** Never let a credential echoed back by a server reach the UI. */
        fun redactSecrets(text: String): String {
            var out = text
            out = schemeCred.replace(out, "\$1 ***")
            out = keyedCred.replace(out, "\$1\$2***")
            out = vendorKey.replace(out, "***")
            out = longToken.replace(out, "***")
            return out
        }

        private fun truncate(s: String, limit: Int): String {
            if (limit <= 0 || s.codePointCount(0, s.length) <= limit) return s
            val end = s.offsetByCodePoints(0, maxOf(limit - 1, 0))
            return s.substring(0, end) + "…"
        }
    }
}
