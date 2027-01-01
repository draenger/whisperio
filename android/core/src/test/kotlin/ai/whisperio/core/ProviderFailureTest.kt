package ai.whisperio.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ProviderFailureTest {
    @Test
    fun `recognises what the user can act on`() {
        assertEquals(ProviderFailure.KEY_REJECTED, ProviderFailure.of("OpenAI error: HTTP 401: Incorrect API key provided"))
        assertEquals(ProviderFailure.KEY_REJECTED, ProviderFailure.of("HTTP 401"))
        assertEquals(ProviderFailure.NO_CREDIT, ProviderFailure.of("Groq error: HTTP 402"))
        assertEquals(ProviderFailure.NO_CREDIT, ProviderFailure.of("OpenAI error: HTTP 429: You exceeded your current quota"))
        assertEquals(ProviderFailure.TOO_MANY_REQUESTS, ProviderFailure.of("OpenAI error: HTTP 429: Slow down"))
        assertEquals(ProviderFailure.SERVER_DOWN, ProviderFailure.of("Mistral error: HTTP 503"))
    }

    @Test
    fun `recognises the real network error text`() {
        val message = ProviderError.Network(ProviderId.OPENAI, "timeout").message!!
        assertEquals(ProviderFailure.UNREACHABLE, ProviderFailure.of(message))
    }

    @Test
    fun `leaves everything else to the original text`() {
        assertNull(ProviderFailure.of("The model returned no text"))
        assertNull(ProviderFailure.of(""))
    }

    @Test
    fun `every status leads to advice, and quota is only about money where it can be`() {
        fun failure(code: Int, detail: String = "x") = ProviderFailure.of("OpenAI error: HTTP $code: $detail")
        assertEquals(ProviderFailure.REJECTED, failure(400, "Unexpected quotation mark"))
        assertEquals(ProviderFailure.REJECTED, failure(400, "quota field is missing"))
        assertEquals(ProviderFailure.REJECTED, failure(400, "'language' is not supported for this model"))
        assertEquals(ProviderFailure.NOT_FOUND, failure(400, "Invalid model: voxtral-small-latest"))
        assertEquals(ProviderFailure.NOT_FOUND, failure(400, "The model `whisper-1` has been deprecated"))
        assertEquals(ProviderFailure.SERVER_DOWN, failure(500, "Quota service is unavailable"))
        assertEquals(ProviderFailure.SERVER_DOWN, failure(500, "insufficient_quota"))
        assertEquals(ProviderFailure.NO_CREDIT, failure(429, "insufficient_quota"))
        assertEquals(ProviderFailure.NO_CREDIT, failure(401, "This request exceeds your quota"))
        assertEquals(ProviderFailure.NO_ACCESS, failure(403))
        assertEquals(ProviderFailure.NOT_FOUND, failure(404))
        assertEquals(ProviderFailure.SERVER_DOWN, failure(408))
        assertEquals(ProviderFailure.TOO_LARGE, failure(413))
        assertEquals(ProviderFailure.BAD_ANSWER, ProviderFailure.of("Unexpected response from OpenAI."))
        assertEquals(ProviderFailure.BAD_ANSWER, ProviderFailure.of("Groq returned no transcript."))
        assertEquals(ProviderFailure.SERVER_DOWN, ProviderFailure.of("AssemblyAI timed out waiting for the transcript."))
    }

    @Test
    fun `the user's own server gets its own advice`() {
        val own = ProviderId.SELFHOSTED
        assertEquals(ProviderFailure.OWN_SERVER_UNREACHABLE, ProviderFailure.of(ProviderError.Network(own, "refused").message!!))
        assertEquals(ProviderFailure.OWN_SERVER_FAILED, ProviderFailure.of(ProviderError.http(own, 500, "").message!!))
        assertEquals(ProviderFailure.OWN_SERVER_KEY_REJECTED, ProviderFailure.of(ProviderError.http(own, 401, "").message!!))
    }

    @Test
    fun `the time to wait survives in the text, also after a long message`() {
        val message = ProviderError.http(ProviderId.GROQ, 429, "word ".repeat(100), retryAfterSeconds = 20).message!!
        assertEquals(ProviderFailure.TOO_MANY_REQUESTS, ProviderFailure.of(message))
        assertEquals(20, ProviderFailure.retryAfterSeconds(message))
        assertNull(ProviderFailure.retryAfterSeconds("Groq error: HTTP 429"))
    }

    @Test
    fun `a limit that refills by itself is not an empty account`() {
        for (text in listOf("Quota of 60 requests per minute exceeded", "quota_exceeded: rate limit", "Slow down", "You exceeded your current quota of 60 requests this minute")) {
            assertEquals(ProviderFailure.TOO_MANY_REQUESTS, ProviderFailure.of("Groq error: HTTP 429: $text"))
        }
        assertEquals(ProviderFailure.NO_CREDIT, ProviderFailure.of("ElevenLabs error: HTTP 401: quota_exceeded"))
    }

    @Test
    fun `a password never reaches the message, however the server writes it`() {
        val cases = listOf(
            "kot" to """{"error":"Bad password kot."}""",
            "a\"b&c" to """{"error":"Bad password a\"b&c"}""",
            "a\"b&c" to "<p>Bad password a&quot;b&amp;c</p>",
            "a&bcd" to """{"error":"Bad password a\u0026bcd"}""",
            "p&ss wd" to "Bad password p%26ss+wd",
        )
        for ((key, body) in cases) {
            val message = ProviderError.http(ProviderId.SELFHOSTED, 401, body, sentKey = key).message!!
            assertEquals("Self-hosted server error: HTTP 401: Bad password ***", message.removeSuffix("."))
        }
    }

    @Test
    fun `short keys do not eat ordinary words or the status`() {
        assertEquals("OpenAI error: HTTP 401: Invalid API key", ProviderError.http(ProviderId.OPENAI, 401, "Invalid API key", sentKey = "k").message)
        assertEquals("OpenAI error: HTTP 401", ProviderError.http(ProviderId.OPENAI, 401, "", sentKey = "401").message)
    }

    @Test
    fun `a password that a header cannot carry gets advice and is not quoted`() {
        val message = runCatching { requireKey(ProviderId.SELFHOSTED, "za\u017c\u00f3\u0142\u0107") }.exceptionOrNull()!!.message!!
        assertEquals(ProviderFailure.KEY_REJECTED, ProviderFailure.of(message))
        assertEquals(false, message.contains("za\u017c"))
        assertEquals(ProviderFailure.KEY_REJECTED, ProviderFailure.of("Unexpected char 0x142 at 10 in Authorization value"))
    }

    @Test
    fun `a failed AssemblyAI job gets advice`() {
        assertEquals(ProviderFailure.REJECTED, ProviderFailure.of("AssemblyAI failed: Transcoding failed"))
    }

    @Test
    fun `an unclear quota is called a limit, not an empty account`() {
        val unclear = listOf(
            "Disk quota exceeded on node 7",
            "quota",
            "Concurrency quota exceeded, retry in a moment",
            "Request quota exceeded, retry in 10 seconds",
            "Quota exceeded for quota metric 'Requests' and limit 'RPM'",
        )
        for (text in unclear) for (code in listOf(401, 403, 429)) {
            assertEquals(ProviderFailure.LIMIT, ProviderFailure.of("Groq error: HTTP $code: $text"), "$code $text")
        }
        assertEquals(ProviderFailure.TOO_MANY_REQUESTS, ProviderFailure.of("Groq error: HTTP 429: Quota exceeded (retry after 20 s)"))
    }

    @Test
    fun `a refused address points to the settings`() {
        val message = ProviderError.BaseUrlRejected(ProviderId.SELFHOSTED, BaseUrlError.Invalid.description).message!!
        assertEquals(ProviderFailure.NOT_FOUND, ProviderFailure.of(message))
        assertEquals(true, BaseUrlError.isInsecureHttp(BaseUrlError.InsecureHttp("example.com").description))
        assertEquals(false, BaseUrlError.isInsecureHttp(BaseUrlError.Invalid.description))
    }

    @Test
    fun `billing trouble is about money`() {
        for (code in listOf(400, 403, 429)) {
            assertEquals(ProviderFailure.NO_CREDIT, ProviderFailure.of("OpenAI error: HTTP $code: Your account is not active, please check your billing details"))
        }
    }

    @Test
    fun `a web page at the address of the own server points to the address`() {
        val message = runCatching { parseObject(ProviderId.SELFHOSTED, "<html>Router</html>") }.exceptionOrNull()!!.message!!
        assertEquals(ProviderFailure.OWN_SERVER_BAD_ANSWER, ProviderFailure.of(message))
        assertEquals(ProviderFailure.OWN_SERVER_BAD_ANSWER, ProviderFailure.of("Self-hosted server returned no transcript."))
    }

    @Test
    fun `a password in an address is masked however it is encoded`() {
        val key = "p&s wd+(x)"
        for (form in listOf("p%26s+wd%2B%28x%29", "p%26s%20wd%2B%28x%29", "p%26s%20wd%2b%28x%29", "p%26s%20wd%2B(x)")) {
            assertEquals("GET /?key=***", ProviderError.maskKey("GET /?key=$form", key), form)
        }
    }

    @Test
    fun `only keys a header can carry are sendable`() {
        assertEquals(listOf(true, true, false, false), listOf("sk-1", "a \"b&c", "za\u017c", "a\nb").map(::isSendableKey))
    }
}
