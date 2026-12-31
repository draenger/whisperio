package ai.whisperio.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import kotlin.test.Test
import kotlin.test.assertEquals

/** What is left in an error text after a real request: never the password, and always what the advice needs. */
class ProviderErrorTextTest {
    private lateinit var server: MockWebServer
    private val client = HttpClients.localClient()
    private val request = TranscriptionRequest(audioFixture(), "en", "")

    @Before fun start() { server = MockWebServer().apply { start() } }
    @After fun stop() { server.shutdown() }

    private fun base() = server.base("/v1")
    private fun message(p: TranscriptionProvider): String =
        runCatching { runBlocking { p.transcribe(request) } }.exceptionOrNull()!!.message!!

    private fun answer(code: Int, body: String, retryAfter: String? = null) = server.enqueue(
        MockResponse().setResponseCode(code).setBody(body)
            .apply { if (retryAfter != null) setHeader("Retry-After", retryAfter) },
    )

    @Test fun everyProviderMasksTheKeyItSent() {
        val providers = listOf(
            SelfHostedProvider(base(), "kot", "m", client), OpenAiProvider("kot", "m", base(), client),
            GroqProvider("kot", "m", base(), client), MistralProvider("kot", "m", base(), client),
            ElevenLabsProvider("kot", "m", base(), client), DeepgramProvider("kot", "m", base(), client),
            AssemblyAiProvider("kot", "m", base(), client),
        )
        for (p in providers) {
            answer(401, "Bad password kot")
            assertEquals("HTTP 401: Bad password ***", message(p).substringAfter("error: "), p.id.name)
        }
    }

    @Test fun aSavedPasswordThatCannotBeSentIsNotQuoted() {
        val key = "za\u017c\u00f3\u0142\u0107"
        assertEquals("Self-hosted server key has characters that cannot be sent.", message(SelfHostedProvider(base(), key, "m", client)))
        assertEquals(0, server.requestCount)
    }

    @Test fun aFailedAssemblyAiJobMasksTheKey() {
        server.enqueueJson("""{"upload_url":"https://cdn/x"}""")
        server.enqueueJson("""{"id":"j"}""")
        server.enqueueJson("""{"status":"error","error":"No access for kot."}""")
        val provider = AssemblyAiProvider("kot", "", base(), client, delayFn = {})
        assertEquals("AssemblyAI failed: No access for ***.", message(provider))
    }

    @Test fun aPasswordThatStartsLikeAHeaderIsMaskedWhole() {
        for (key in listOf("Token abc", "Bearer abc")) {
            val sent = key.replace(" ", "%20")
            for (p in listOf(SelfHostedProvider(base(), key, "m", client), ElevenLabsProvider(key, "m", base(), client))) {
                answer(401, "GET /?pw=$sent")
                assertEquals("HTTP 401: GET /?pw=***", message(p).substringAfter("error: "), "${p.id.name} $key")
            }
        }
    }

    @Test fun aShortPasswordAfterAnEncodedSpaceIsMasked() {
        assertEquals("/?msg=Bad%20password%20***%20end", ProviderError.maskKey("/?msg=Bad%20password%20kot%20end", "kot"))
        assertEquals("Bad%20password", ProviderError.maskKey("Bad%20password", "a"))
        for (before in listOf("%2520", "%252520", "\\u0022", "\\u003a", "\\n", "\\t")) {
            assertEquals("pw$before***", ProviderError.maskKey("pw${before}kot", "kot"), before)
        }
    }

    @Test fun everyWayToWriteACharacterIsKnown() {
        val key = "a\"b&c d"
        val forms = listOf(
            "a&#34;b&#38;c d", "a&#x22;b&#X26;c d", "a&quot;b&amp;c d", "a%22b&c+d", "a\"b%26c%20d",
            "a\\u0022b\\u0026c d", "a\\\"b&c d",
        )
        for (form in forms) assertEquals("<***>", ProviderError.maskKey("<$form>", key), form)
        assertEquals("x ***", ProviderError.maskKey("x p\\\\q\\/r", "p\\q/r"))
        for (quote in listOf("&#x27;", "&apos;")) assertEquals("it***", ProviderError.maskKey("it${quote}s&amp;co", "'s&co"))
    }

    @Test fun aPasswordIsMaskedBeforeTagsAreDropped() {
        val e = ProviderError.http(ProviderId.SELFHOSTED, 401, "<p>Bad a<b>cd</p>", sentKey = "a<b>cd")
        assertEquals("HTTP 401: Bad ***", e.detail)
    }

    @Test fun onlyAPositiveNumberOfSecondsIsATimeToWait() {
        val cases = listOf("20" to 20, "0" to null, "-5" to null, "soon" to null, "Wed, 21 Oct 2026 07:28:00 GMT" to null)
        for ((header, wait) in cases) {
            answer(429, "Slow down", header)
            val text = message(GroqProvider("k-12345", "m", base(), client))
            assertEquals(wait, ProviderFailure.retryAfterSeconds(text), header)
        }
    }

    @Test fun deepgramsErrMsgIsRead() {
        val e = ProviderError.http(ProviderId.DEEPGRAM, 400, """{"err_code":"X","err_msg":"Bad audio"}""")
        assertEquals("HTTP 400: Bad audio", e.detail)
    }

    @Test fun moneyIsRecognisedInEveryWording() {
        for (text in listOf("Billing hard limit has been reached", "Your balance is negative", "Out of credits", "Insufficient funds", "Project does not have enough credits")) {
            assertEquals(ProviderFailure.NO_CREDIT, ProviderFailure.of("OpenAI error: HTTP 400: $text"), text)
        }
    }
}
