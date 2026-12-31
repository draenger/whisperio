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
        assertNull(ProviderFailure.of("OpenAI error: HTTP 400: Unsupported audio"))
        assertNull(ProviderFailure.of("The model returned no text"))
        assertNull(ProviderFailure.of(""))
    }
}
