package ai.whisperio.core

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Before
import java.net.InetAddress
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Every provider against a server that is as strict as its documentation: a field or a model it does not list is
 * refused. And what a person is left with when that server refuses, is silent or hangs up.
 */
class ProviderContractTest {
    private val key = "key-0123456789"
    private val server = MockWebServer()

    /** Anything that arrives here went to a provider that was not asked for. */
    private val stranger = MockWebServer()
    private val seen: MutableList<RecordedRequest> = Collections.synchronizedList(mutableListOf())
    private val audio = audioFixture()

    /** Like a provider's host, the name has several addresses; each of them is a way for OkHttp to send again. */
    private val client: OkHttpClient = HttpClients.localClient().newBuilder()
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> =
                (1..4).map { InetAddress.getByAddress(hostname, byteArrayOf(127, 0, 0, it.toByte())) }
        })
        .readTimeout(400, TimeUnit.MILLISECONDS)
        .build()

    @Before fun start() {
        server.start(InetAddress.getByName("0.0.0.0"), 0)
        stranger.start()
    }

    @After fun stop() {
        server.shutdown()
        stranger.shutdown()
    }

    private val at get() = "http://localhost:${server.port}"

    private fun provider(id: ProviderId, model: String = ProviderCatalog.info(id).defaultModel, now: Long = BEFORE): TranscriptionProvider = when (id) {
        ProviderId.OPENAI -> OpenAiProvider(key, model, "$at/v1", client, atOpenAi = true, now = { now })
        ProviderId.GROQ -> GroqProvider(key, model, "$at/v1", client)
        ProviderId.MISTRAL -> MistralProvider(key, model, "$at/v1", client)
        ProviderId.ELEVENLABS -> ElevenLabsProvider(key, model, "$at/v1", client)
        ProviderId.DEEPGRAM -> DeepgramProvider(key, model, "$at/v1", client)
        ProviderId.ASSEMBLYAI -> AssemblyAiProvider(key, model, "$at/v2", client, delayFn = {})
        ProviderId.SELFHOSTED -> SelfHostedProvider("$at/v1", key, model, client)
    }

    /** What the documentation allows; null = accepted. */
    private fun complaint(id: ProviderId, r: RecordedRequest): String? {
        if (r.path!!.endsWith("/upload") || r.method == "GET") return null
        val fields: List<Pair<String, String>> = when (id) {
            ProviderId.DEEPGRAM -> r.requestUrl!!.run { queryParameterNames.map { it to queryParameter(it)!! } }
            ProviderId.ASSEMBLYAI -> (Json.parseToJsonElement(r.body.clone().readUtf8()) as JsonObject).map { it.key to it.value.toString().trim('"') }
            else -> r.multipartParts().map { it.name to if (it.filename == null) it.body else "" }
        }
        fun value(name: String) = fields.firstOrNull { it.first == name }?.second
        val model = value(if (id == ProviderId.ELEVENLABS) "model_id" else if (id == ProviderId.ASSEMBLYAI) "speech_models" else "model")
        val (models, allowed) = when (id) {
            ProviderId.OPENAI -> setOf("gpt-transcribe", "gpt-4o-transcribe") to
                setOf("model", "file", "prompt", if (model == "gpt-transcribe") "languages[]" else "language")
            ProviderId.GROQ -> setOf("whisper-large-v3-turbo", "whisper-large-v3") to setOf("model", "file", "language", "prompt")
            ProviderId.MISTRAL -> setOf("voxtral-small-transcribe-3", "voxtral-mini-transcribe-3") to setOf("model", "file", "language")
            ProviderId.ELEVENLABS -> setOf("scribe_v1", "scribe_v2") to setOf("model_id", "file", "language_code", "keyterms")
            ProviderId.DEEPGRAM -> setOf("nova-3", "nova-2", "whisper-large") to setOf("model", "smart_format", "language")
            ProviderId.ASSEMBLYAI -> setOf("""["universal-2"]""", """["assemblyai-stt-3-7","universal-2"]""") to
                setOf("audio_url", "speech_models", "language_code", "language_detection")
            ProviderId.SELFHOSTED -> setOf("whisper-1") to setOf("model", "file", "language")
        }
        fields.firstOrNull { it.first !in allowed }?.let { return "Unknown parameter: ${it.first}" }
        if (model !in models) return "Invalid model: $model"
        if (value("language_code") != null && value("language_detection") != null) return "language_code with language_detection"
        fields.filter { it.first.startsWith("language") && it.first != "language_detection" }.forEach { if (it.second.length != 2) return "Bad language: ${it.second}" }
        fields.filter { it.first == "keyterms" }.forEach { f -> if (f.second.any { it in "<>{}[]\\" }) return "Bad keyterm: ${f.second}" }
        return null
    }

    private fun good(id: ProviderId, r: RecordedRequest): MockResponse = MockResponse().setBody(
        when {
            id == ProviderId.DEEPGRAM -> """{"results":{"channels":[{"alternatives":[{"transcript":"text"}]}]}}"""
            r.path!!.endsWith("/upload") -> """{"upload_url":"https://cdn.example/a"}"""
            id == ProviderId.ASSEMBLYAI && r.method == "POST" -> """{"id":"1"}"""
            else -> """{"status":"completed","text":"text"}"""
        },
    )

    private fun answer(id: ProviderId, reply: (RecordedRequest) -> MockResponse = { good(id, it) }) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                return complaint(id, request)?.let { refusal(400, it) } ?: reply(request)
            }
        }
    }

    private fun refusal(code: Int, message: String) =
        MockResponse().setResponseCode(code).setBody(JsonObject(mapOf("error" to JsonObject(mapOf("message" to JsonPrimitive(message))))).toString())

    /** Requests that carried the recording. */
    private fun uploads() = seen.count { r -> audio.readText() in r.body.clone().readUtf8() }

    @Test fun everyOfferedModelIsAskedTheWayItsProviderDocuments() = runBlocking<Unit> {
        for (id in ProviderId.entries) for (model in ProviderCatalog.info(id).modelChips) for (language in listOf("auto", "pl")) for (words in listOf("", "Whisperio, Zryw")) {
            seen.clear()
            answer(id)
            val r = provider(id, model).transcribe(TranscriptionRequest(audio, language, words))
            assertEquals("text", r.text, "$id $model $language")
            assertEquals(1, uploads(), "$id $model")
        }
    }

    /** What goes wrong, and what the person has to be told. */
    private val failures: List<Triple<String, MockResponse, (ProviderId) -> ProviderFailure>> = listOf(
        Triple("400 field", refusal(400, "Unknown parameter: 'language'."), { _ -> ProviderFailure.REJECTED }),
        Triple("400 model", refusal(400, "Invalid model: some-model"), { _ -> ProviderFailure.NOT_FOUND }),
        Triple("404 model", refusal(404, "The model `some-model` does not exist or you do not have access to it."), { _ -> ProviderFailure.NOT_FOUND }),
        Triple("401", refusal(401, "Incorrect API key provided: $key"), { if (it == ProviderId.SELFHOSTED) ProviderFailure.OWN_SERVER_KEY_REJECTED else ProviderFailure.KEY_REJECTED }),
        Triple("429", refusal(429, "Rate limit reached"), { _ -> ProviderFailure.TOO_MANY_REQUESTS }),
        Triple("500", refusal(500, "oops"), { if (it == ProviderId.SELFHOSTED) ProviderFailure.OWN_SERVER_FAILED else ProviderFailure.SERVER_DOWN }),
        Triple("silence", MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE), ::unreachable),
        Triple("no answer, line cut", MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST), ::unreachable),
        Triple("answer cut", MockResponse().setBody("""{"text":"half of the te""".padEnd(9000)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY), ::unreachable),
    )

    private fun unreachable(id: ProviderId) =
        if (id == ProviderId.SELFHOSTED) ProviderFailure.OWN_SERVER_UNREACHABLE else ProviderFailure.UNREACHABLE

    @Test fun aFailureIsToldTruthfullyAndTheRecordingGoesNowhereElse() = runBlocking<Unit> {
        val before = audio.readBytes()
        for (id in ProviderId.entries) for ((name, response, expected) in failures) {
            seen.clear()
            answer(id) { response.clone() }
            val others = (ProviderId.entries - id).map { ProviderConfig(it, "", key) }
            val asked = mutableListOf<ProviderId>()
            val chain = ChainFactory(ChainSettings(listOf(ProviderConfig(id, "", key)) + others, fallbackEnabled = false, cloudConsentGranted = true)) {
                asked += it.id
                if (it.id == id) provider(id) else GroqProvider(key, "", stranger.base("/v1"), client)
            }.makeChain()
            val e = assertFailsWith<ProviderError.AllProvidersFailed>("$id $name") { chain.transcribe(TranscriptionRequest(audio, "pl", "Whisperio")) }
            assertEquals(expected(id), ProviderFailure.of(e.message!!), "$id $name: ${e.message}")
            assertFalse(key in e.message!!, e.message)
            assertTrue(uploads() in 1..2, "$id $name was sent ${uploads()} times")
            assertEquals(listOf(id), asked)
            assertEquals(0, stranger.requestCount)
            assertTrue(before.contentEquals(audio.readBytes()), "$id $name changed the recording")
        }
    }

    @Test fun theOldOpenAiModelHelpsUntilItsLastDayOnly() = runBlocking<Unit> {
        for ((now, tries) in listOf(FEB_25 to 2, FEB_27 to 1)) for (code in listOf(400, 404)) {
            seen.clear()
            answer(ProviderId.OPENAI) { r ->
                if (r.fields()["model"] == "gpt-transcribe") refusal(code, "The model `gpt-transcribe` does not exist") else good(ProviderId.OPENAI, r)
            }
            val result = runCatching { provider(ProviderId.OPENAI, now = now).transcribe(TranscriptionRequest(audio, "pl")) }
            assertEquals(tries, uploads())
            if (tries == 2) assertEquals("gpt-4o-transcribe", result.getOrThrow().model)
            else assertTrue("gpt-transcribe" in result.exceptionOrNull()!!.message!!)
        }
    }

    private companion object {
        const val FEB_25 = 1_803_556_800_000L // 2027-02-25 12:00 UTC
        const val FEB_27 = 1_803_729_600_000L // 2027-02-27 12:00 UTC
        const val BEFORE = 1_800_000_000_000L
    }
}
