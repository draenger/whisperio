package ai.whisperio.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull

class KeyValidatorTest {
    private lateinit var server: MockWebServer
    private val client = HttpClients.localClient()

    @Before fun start() { server = MockWebServer().apply { start() } }
    @After fun stop() { server.shutdown() }

    private fun validator(id: ProviderId, prefix: String) =
        KeyValidator(client, mapOf(id to server.base(prefix)))

    private fun verifyGet(id: ProviderId, prefix: String, expectedPath: String, header: String, expectedValue: String) =
        runBlocking<Unit> {
            server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
            assertEquals(KeyValidation.Valid, validator(id, prefix).validate(id, "the-key"))
            val rec = server.takeRequest()
            assertEquals("GET", rec.method)
            assertEquals(expectedPath, rec.path)
            assertEquals(expectedValue, rec.getHeader(header))
        }

    @Test fun openAi() = verifyGet(ProviderId.OPENAI, "/v1", "/v1/models", "Authorization", "Bearer the-key")
    @Test fun groq() = verifyGet(ProviderId.GROQ, "/openai/v1", "/openai/v1/models", "Authorization", "Bearer the-key")
    @Test fun mistral() = verifyGet(ProviderId.MISTRAL, "/v1", "/v1/models", "Authorization", "Bearer the-key")
    @Test fun elevenLabs() = verifyGet(ProviderId.ELEVENLABS, "/v1", "/v1/user", "xi-api-key", "the-key")
    @Test fun deepgram() = verifyGet(ProviderId.DEEPGRAM, "/v1", "/v1/projects", "Authorization", "Token the-key")
    @Test fun assemblyAi() = verifyGet(ProviderId.ASSEMBLYAI, "/v2", "/v2/transcript?limit=1", "authorization", "the-key")

    @Test fun statusMapping() = runBlocking<Unit> {
        val v = validator(ProviderId.OPENAI, "/v1")
        server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(KeyValidation.InvalidKey, v.validate(ProviderId.OPENAI, "k"))
        server.enqueue(MockResponse().setResponseCode(403))
        assertEquals(KeyValidation.InvalidKey, v.validate(ProviderId.OPENAI, "k"))
        server.enqueue(MockResponse().setResponseCode(500))
        assertEquals(KeyValidation.Unexpected(500), v.validate(ProviderId.OPENAI, "k"))
        server.enqueue(MockResponse().setResponseCode(204))
        assertEquals(KeyValidation.Valid, v.validate(ProviderId.OPENAI, "k"))
    }

    @Test fun transportFailureIsNetwork() = runBlocking<Unit> {
        val v = validator(ProviderId.OPENAI, "/v1")
        server.shutdown()
        assertIs<KeyValidation.Network>(v.validate(ProviderId.OPENAI, "k"))
    }

    @Test fun networkMessageIsRedacted() = runBlocking<Unit> {
        val leaky = client.newBuilder().addInterceptor { throw java.io.IOException("boom xi-api-key: hunter2hunter2") }.build()
        val v = KeyValidator(leaky, mapOf(ProviderId.OPENAI to server.base("/v1")))
        val r = assertIs<KeyValidation.Network>(v.validate(ProviderId.OPENAI, "k"))
        assertFalse(r.toString().contains("hunter2hunter2"))
    }

    @Test fun redirectIsNotFollowedAndIsUnexpected() = runBlocking<Unit> {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "http://example.com/"))
        assertEquals(KeyValidation.Unexpected(302), validator(ProviderId.OPENAI, "/v1").validate(ProviderId.OPENAI, "k"))
        assertEquals(1, server.requestCount)
    }

    @Test fun selfHostedAddressIsCheckedBeforeAnythingIsSent() = runBlocking<Unit> {
        val v = KeyValidator(client)
        assertIs<KeyValidation.InvalidUrl>(v.validateSelfHosted("http://example.com", "pw"))
        assertEquals(KeyValidation.Unexpected(0), v.validateSelfHosted("  ", "pw"))
        assertEquals(KeyValidation.InvalidKey, v.validateSelfHosted(server.base(), "za\u017c"))
        assertEquals(0, server.requestCount)
    }

    @Test fun selfHostedIsReallyAsked() = runBlocking<Unit> {
        val v = KeyValidator(client)
        for ((key, header) in listOf(" pw " to "Bearer pw", "" to null, null to null)) {
            server.enqueueJson("""{"data":[]}""")
            assertEquals(KeyValidation.Valid, v.validateSelfHosted(server.base(), key))
            val rec = server.takeRequest()
            assertEquals("GET /v1/models", "${rec.method} ${rec.path}")
            assertEquals(header, rec.getHeader("Authorization"))
        }
    }

    @Test fun selfHostedSaysValidOnlyWhenTheServerDoes() = runBlocking<Unit> {
        val v = KeyValidator(client)
        for (code in listOf(401, 403)) {
            server.enqueueJson("{}", code)
            assertEquals(KeyValidation.InvalidKey, v.validateSelfHosted(server.base(), "pw"), "$code")
        }
        for (code in listOf(302, 404, 405, 500, 501)) {
            server.enqueueJson("{}", code)
            assertEquals(KeyValidation.Unverified, v.validateSelfHosted(server.base(), "pw"), "$code")
        }
        for (page in listOf("<html>Router</html>", "")) {
            server.enqueue(MockResponse().setBody(page))
            assertEquals(KeyValidation.Unverified, v.validateSelfHosted(server.base(), "pw"), page)
        }
        val gone = server.base()
        server.shutdown()
        assertIs<KeyValidation.Network>(v.validateSelfHosted(gone, "pw"))
    }

    @Test fun defaultsPointAtTheOfficialHosts() {
        assertNull(ProviderCatalog.info(ProviderId.SELFHOSTED).defaultBaseUrl)
        assertEquals("https://api.openai.com/v1", ProviderCatalog.info(ProviderId.OPENAI).defaultBaseUrl)
    }
}
