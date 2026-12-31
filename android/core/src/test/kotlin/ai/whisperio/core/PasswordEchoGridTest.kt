package ai.whisperio.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import java.net.URLEncoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Every kind of password, sent back by the server in every way, through every provider. */
class PasswordEchoGridTest {
    private val request = TranscriptionRequest(audioFixture(), "en", "")
    private var body = ""
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(401).message("")
            .body(body.toResponseBody()).build()
    }.build()
    private val url = "http://localhost/v1"

    private fun senders(key: String): Map<String, TranscriptionProvider> = mapOf(
        "openai" to OpenAiProvider(key, "m", client = client),
        "openai, own address" to OpenAiProvider(key, "m", url, client),
        "groq" to GroqProvider(key, "m", url, client),
        "mistral" to MistralProvider(key, "m", url, client),
        "elevenlabs" to ElevenLabsProvider(key, "m", url, client),
        "deepgram" to DeepgramProvider(key, "m", url, client),
        "assemblyai" to AssemblyAiProvider(key, "m", url, client),
        "own server" to SelfHostedProvider(url, key, "m", client),
    )

    private val passwords = listOf(
        "k", "7", "&", "ab", "x9", "kot", "a b", "\"", "\"a", "it's", "Token", "Token ", "Token abc", "Bearer", "Bearer abc",
        "Bearer x", "correct horse battery", "a\"b&c", "p&ss wd", "<b>x</b>", "a+b=c%d", "back\\slash/x", "UPPER lower",
        "MiXeD", "\$1\\E.*(", "%20", "&amp;", "{\"a\":1}", "x".repeat(300), "aB3".repeat(500), "Ab9&\" ".repeat(200) + "z",
    )

    private fun json(s: String) = s.replace("\\", "\\\\").replace("\"", "\\\"")
    private fun html(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;")
    private fun plus(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun percent(s: String) = plus(s).replace("+", "%20")
    private fun unicode(s: String) = s.map { if (it.isLetterOrDigit()) "$it" else "\\u%04x".format(it.code) }.joinToString("")
    private fun everyPercent(s: String) = s.map { "%%%02x".format(it.code) }.joinToString("")

    private val written = mapOf<String, (String) -> String>(
        "as it is" to { it }, "json" to ::json, "html" to ::html, "plus" to ::plus, "percent" to ::percent,
        "small percent" to { percent(it).replace(Regex("%[0-9A-F]{2}")) { m -> m.value.lowercase() } },
        "unicode" to ::unicode, "all percent" to ::everyPercent,
        "mixed" to { s -> s.mapIndexed { i, c -> listOf(::percent, ::html, ::json)[i % 3]("$c") }.joinToString("") },
        "html in json" to { json(html(it)) }, "json in json" to { json(json(it)) }, "html twice" to { html(html(it)) },
        "percent twice" to { percent(percent(it)) }, "percent in html" to { html(percent(it)) },
        "lower case" to { it.lowercase() }, "upper case" to { it.uppercase() }, "lower case percent" to { percent(it).lowercase() },
    )

    private val carriers = mapOf<String, Pair<(String) -> String, List<String>>>(
        "text" to ({ s: String -> "Denied for $s now" } to listOf("Denied for *** now")),
        "quoted" to ({ s: String -> "Denied for '$s' now" } to listOf("Denied for '***' now")),
        "json" to ({ s: String -> """{"error":{"message":"Denied for $s now"}}""" } to listOf("Denied for *** now", "")),
        "page" to ({ s: String -> "<html><p>Denied for $s now</p></html>" } to listOf("Denied for *** now")),
        "address" to ({ s: String -> "GET /?q=no%20$s%20x" } to listOf("GET /?q=no%20***%20x")),
    )

    @Test fun noPasswordIsLeftAndNothingElseIsEaten() {
        var cases = 0
        val bad = mutableListOf<String>()
        for (key in passwords) for ((form, write) in written) for ((carrier, c) in carriers) {
            val echoed = write(key.trim())
            // A bare quote ends the JSON text early: no server can send that.
            if (carrier == "json" && ("\"" in key || "\\" in key) && form !in setOf("json", "unicode", "html", "percent", "all percent", "html in json", "json in json")) continue
            body = c.first(echoed)
            for ((sender, provider) in senders(key)) {
                cases++
                val text = runCatching { runBlocking { provider.transcribe(request) } }.exceptionOrNull()!!.message!!
                val detail = ProviderError.redactSecrets(text).substringAfter("HTTP 401").removePrefix(": ")
                if (detail !in c.second) bad += "$sender | ${key.take(24)} | $form | $carrier -> ${detail.take(90)}"
            }
        }
        println("password cases: $cases, wrong: ${bad.size}")
        assertTrue(bad.isEmpty(), "${bad.size} of $cases:\n" + bad.take(100).joinToString("\n"))
    }

    @Test fun ordinaryTextIsLeftAlone() {
        val messages = listOf(
            "Incorrect API key provided. You can find your API key at https://platform.openai.com/account/api-keys.",
            "Rate limit reached for model `whisper-large-v3` in organization on requests per minute (RPM): Limit 20, Used 20. Please try again in 2.5s.",
            "You exceeded your current quota, please check your plan and billing details.",
            "This request exceeds your quota of 10000. You have 12 credits remaining, while 345 credits are required for this request.",
            "Bad Request: failed to process audio: corrupt or unsupported data", "Invalid file format. Supported formats: ['flac', 'm4a', 'mp3']",
            "Project does not have access to the requested model.", "GET /v1/audio/transcriptions?model=a&language=en&response_format=json",
            "Internal server error (id 7f3a) - it's not you, it's us & we're on it", "C:\\models\\ggml-base.bin: 100% loaded, \"en\" + \"pl\"",
        )
        // None of these is in a message as a whole word, but the short ones are inside many words.
        val passwords = listOf("k", "e", "ab", "rat", "red", "kot", "x9", "e%", "key!", "r a", "hunter2", "correct horse", "Token abc", "a\"b&c", "\\\\x")
        for (key in passwords) for (m in messages) assertEquals(m, ProviderError.maskKey(m, key), key)
    }

    @Test fun aLongAnswerIsMaskedInTime() {
        val mb = 1 shl 20
        val answers = mapOf(
            "words" to "Bad password kot ".repeat(mb / 17), "one letter" to "a".repeat(mb), "percent" to "%20".repeat(mb / 3),
            "tags" to "<script>".repeat(mb / 8), "spaces" to " ".repeat(mb), "backslash" to "\\".repeat(mb),
            "that key" to "", "entities" to "&#0000000".repeat(mb / 9), "zeros" to "&#" + "0".repeat(mb),
        )
        val keys = listOf("kot", "a", "a b", "a".repeat(400) + "b", "&".repeat(400) + "b", " ".repeat(3) + "\\".repeat(400) + "b", "0&", "Ab9&\" ".repeat(1500))
        for ((name, answer) in answers) for (key in keys) {
            val start = System.nanoTime()
            val error = runCatching { ProviderError.http(ProviderId.SELFHOSTED, 401, answer.ifEmpty { "$key ".repeat(mb / (key.length + 1)) }, sentKey = key) }.exceptionOrNull()
            val ms = (System.nanoTime() - start) / 1_000_000
            println("1 MB of $name, key of ${key.length}: $ms ms ${error?.javaClass?.simpleName.orEmpty()}")
            assertEquals(null, error, name)
            assertTrue(ms < 5_000, "$name, key of ${key.length}: $ms ms")
        }
    }

    /** A form that fits a character in two ways would double the work with every such character. */
    @Test(timeout = 10_000) fun aPasswordThatTheServerCutsShortIsFollowedInTime() {
        for (c in ' '..'~') for (write in written.values) {
            val key = "$c".repeat(60) + "~!"
            val cut = write("$c".repeat(60))
            assertEquals("<$cut>", ProviderError.maskKey("<$cut>", key), "$c")
        }
    }

    @Test fun aPasswordCutOffByTheLengthLimitIsNotShown() {
        val key = "correct horse battery"
        for (cut in 1..key.length) {
            val answer = " ".repeat((1 shl 16) - cut) + key + " x".repeat(100)
            assertEquals("", ProviderError.maskKey(answer, key).replace("***", "").trim(), "$cut")
        }
    }
}
