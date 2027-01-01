package ai.whisperio.core

import kotlinx.coroutines.delay
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * AssemblyAI upload -> transcript job -> poll (port of Engine/AssemblyAIProvider.swift).
 * Like iOS, sleeps [pollIntervalMs] before every poll, max [maxPolls] polls. [delayFn] is the
 * injectable clock for tests.
 */
class AssemblyAiProvider(
    private val apiKey: String?,
    private val model: String,
    private val baseUrl: String = DEFAULT_BASE,
    private val client: OkHttpClient = HttpClients.secureClient,
    private val pollIntervalMs: Long = 2_000,
    private val maxPolls: Int = 150,
    private val delayFn: suspend (Long) -> Unit = { delay(it) },
) : TranscriptionProvider {
    override val id = ProviderId.ASSEMBLYAI
    override val isConfigured get() = !apiKey.isNullOrBlank()

    internal fun apiModel(): String = when (val m = model.trim()) {
        "", "universal", "universal-1", "best" -> "universal-2"
        else -> m
    }

    /**
     * For the field `speech_models`; the older `speech_model` is ignored by now. The newest model does not know every
     * language; with a second one behind it, language detection can still pick that.
     * https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model (read on 2027-01-01)
     */
    private fun apiModels(): List<String> = apiModel()
        .let { if (it == "assemblyai-stt-3-7") listOf(it, "universal-2") else listOf(it) }

    override suspend fun transcribe(request: TranscriptionRequest): TranscriptionResult {
        val key = requireKey(id, apiKey)
        ProviderCatalog.info(id).maxUploadBytes?.let { checkUploadSize(request.audio, it) }
        val base = baseUrl.toHttpUrlStrict()
        val m = apiModel()

        // 1. Upload raw audio.
        val upload = Request.Builder().url(base.child("upload"))
            .header("authorization", key)
            .post(request.audio.asRequestBody(OCTET_STREAM)).build()
        val audioUrl = parseObject(id, client.executeText(id, upload, "upload")).string("upload_url")
            ?: throw ProviderError.Failed(id, "AssemblyAI returned no upload URL.")

        // 2. Create the transcript job.
        val auto = isAutoLanguage(request.language)
        val json = buildJsonObject {
            put("audio_url", audioUrl)
            putJsonArray("speech_models") { apiModels().forEach { add(it) } }
            if (auto) put("language_detection", true) else put("language_code", request.language.trim())
        }.toString()
        val create = Request.Builder().url(base.child("transcript"))
            .header("authorization", key)
            .post(json.toRequestBody(JSON_MEDIA)).build()
        val jobId = parseObject(id, client.executeText(id, create, "transcript")).string("id")
            ?: throw ProviderError.Failed(id, "AssemblyAI returned no job id.")

        // 3. Poll until the job settles.
        repeat(maxPolls) {
            delayFn(pollIntervalMs)
            val poll = Request.Builder().url(base.child("transcript/$jobId"))
                .header("authorization", key).get().build()
            val state = parseObject(id, client.executeText(id, poll, "status"))
            when (state.string("status")) {
                "completed" -> {
                    val text = state.string("text")
                        ?: throw ProviderError.Failed(id, "AssemblyAI returned no transcript.")
                    return TranscriptionResult(text, id, m)
                }
                "error" -> throw ProviderError.Failed(
                    id,
                    "AssemblyAI failed: ${ProviderError.redactSecrets(ProviderError.maskKey(state.string("error") ?: "unknown error", key))}",
                )
                else -> Unit // queued / processing
            }
        }
        throw ProviderError.Failed(id, "AssemblyAI timed out waiting for the transcript.")
    }

    companion object {
        const val DEFAULT_BASE = "https://api.assemblyai.com/v2"
    }
}
