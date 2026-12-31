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
        assertEquals(ProviderFailure.SERVER_DOWN, failure(500, "Quota service is unavailable"))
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
        assertEquals(ProviderFailure.KEY_REJECTED, ProviderFailure.of(ProviderError.http(own, 401, "").message!!))
    }

    @Test
    fun `the time to wait survives in the text, also after a long message`() {
        val message = ProviderError.http(ProviderId.GROQ, 429, "word ".repeat(100), retryAfterSeconds = 20).message!!
        assertEquals(ProviderFailure.TOO_MANY_REQUESTS, ProviderFailure.of(message))
        assertEquals(20, ProviderFailure.retryAfterSeconds(message))
        assertNull(ProviderFailure.retryAfterSeconds("Groq error: HTTP 429"))
    }
}
