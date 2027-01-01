package ai.whisperio.core

import okhttp3.OkHttpClient

/**
 * OpenAI `/audio/transcriptions` (port of Engine/OpenAIProvider.swift, non-diarized path).
 *
 * [baseUrl] null/blank = official API. A custom base must pass [BaseUrlPolicy]; the caller should
 * then supply [HttpClients.localClient] (the default client is TLS-only). Tests pass a
 * MockWebServer URL with a local client, and [atOpenAi] to be treated as the official API.
 */
class OpenAiProvider(
    private val apiKey: String?,
    private val model: String,
    baseUrl: String? = null,
    private val client: OkHttpClient = HttpClients.secureClient,
    private val atOpenAi: Boolean = OpenAiModels.isOpenAi(baseUrl),
    private val now: () -> Long = System::currentTimeMillis,
) : TranscriptionProvider {
    override val id = ProviderId.OPENAI
    private val base = baseUrl?.trim().takeUnless { it.isNullOrEmpty() } ?: DEFAULT_BASE
    override val isConfigured get() = !apiKey.isNullOrBlank()

    override suspend fun transcribe(request: TranscriptionRequest): TranscriptionResult {
        val key = requireKey(id, apiKey)
        val url = baseUrlOrThrow(id, base).child("audio/transcriptions")
        ProviderCatalog.info(id).maxUploadBytes?.let { checkUploadSize(request.audio, it) }
        suspend fun ask(model: String): TranscriptionResult {
            // The new model takes a list instead, also when another server passes it on.
            val languageField = if (model == OpenAiModels.SPEECH) "languages[]" else "language"
            return TranscriptionResult(client.postOpenAiStyle(id, url, key, model, request, sendPrompt = true, languageField), id, model)
        }
        val wanted = OpenAiModels.current(model, atOpenAi)
        try {
            return ask(wanted)
        } catch (first: ProviderError.Http) {
            val hasOld = atOpenAi && wanted == OpenAiModels.SPEECH && now() < OpenAiModels.OLD_SPEECH_ENDS
            if (!hasOld || first.status !in setOf(400, 404)) throw first
            try {
                return ask(OpenAiModels.OLD_SPEECH)
            } catch (_: ProviderError.Http) {
                throw first // about the model that stays
            }
        }
    }

    companion object {
        const val DEFAULT_BASE = "https://api.openai.com/v1"
    }
}
