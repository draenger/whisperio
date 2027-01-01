package ai.whisperio.core

import okhttp3.OkHttpClient

/** Mistral Voxtral via the OpenAI-compatible endpoint (port of Engine/MistralProvider.swift). No prompt field. */
class MistralProvider(
    private val apiKey: String?,
    private val model: String,
    private val baseUrl: String = DEFAULT_BASE,
    private val client: OkHttpClient = HttpClients.secureClient,
) : TranscriptionProvider {
    override val id = ProviderId.MISTRAL
    override val isConfigured get() = !apiKey.isNullOrBlank()

    internal fun apiModel(): String = when (val m = model.trim()) {
        // The -latest names are of a chat model and of one that goes away in April 2027:
        // https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-files (read on 2027-01-01).
        "", "voxtral-small", "voxtral-small-latest" -> "voxtral-small-transcribe-3"
        "voxtral-mini", "voxtral-mini-latest" -> "voxtral-mini-transcribe-3"
        else -> m
    }

    override suspend fun transcribe(request: TranscriptionRequest): TranscriptionResult {
        val key = requireKey(id, apiKey)
        ProviderCatalog.info(id).maxUploadBytes?.let { checkUploadSize(request.audio, it) }
        val url = baseUrl.toHttpUrlStrict().child("audio/transcriptions")
        val m = apiModel()
        return TranscriptionResult(client.postOpenAiStyle(id, url, key, m, request, sendPrompt = false), id, m)
    }

    companion object {
        const val DEFAULT_BASE = "https://api.mistral.ai/v1"
    }
}
