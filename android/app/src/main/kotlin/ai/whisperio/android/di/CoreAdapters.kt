package ai.whisperio.android.di

import ai.whisperio.core.BaseUrlPolicy
import ai.whisperio.core.ChainFactory
import ai.whisperio.core.ChainSettings
import ai.whisperio.core.HttpClients
import ai.whisperio.core.KeyValidation
import ai.whisperio.core.KeyValidator
import ai.whisperio.core.ProviderCatalog
import ai.whisperio.core.ProviderError
import ai.whisperio.core.ProviderId
import ai.whisperio.core.Snippet
import ai.whisperio.core.Snippets
import ai.whisperio.core.TextCleaner
import ai.whisperio.core.TranscriptionRequest
import ai.whisperio.core.TranscriptionResult
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** The ONLY file in :app that calls :core implementation classes (everything else uses Api.kt). */
class CoreTranscriber : Transcriber {
    override suspend fun transcribe(req: TranscriptionRequest, settings: ChainSettings): TranscriptionResult =
        try {
            ChainFactory(settings).makeChain().transcribe(req)
        } catch (e: ProviderError) {
            generateSequence<Throwable>(e) { it.cause }.filterIsInstance<ProviderError.FileTooLarge>().firstOrNull()
                ?.let { throw UploadTooLargeException(it.message) }
            throw e
        }
}

class CoreKeyChecker : KeyChecker {
    override suspend fun validate(id: ProviderId, key: String?, baseUrl: String?): KeyValidation =
        when {
            // The same transport as the real provider: cleartext only for hosts passing BaseUrlPolicy.
            id == ProviderId.SELFHOSTED -> KeyValidator(HttpClients.localClient()).validateSelfHosted(baseUrl.orEmpty(), key)
            // A custom OpenAI-compatible base URL is checked against that host, not api.openai.com. It uses the same
            // transport as the real provider (DefaultProviders): cleartext only for hosts passing BaseUrlPolicy.
            !baseUrl.isNullOrBlank() ->
                KeyValidator(HttpClients.localClient(), mapOf(id to baseUrl)).validate(id, key.orEmpty())
            else -> KeyValidator().validate(id, key.orEmpty())
        }
}

class CoreModelCatalog : ModelCatalog {
    override fun defaultModel(id: ProviderId): String = ProviderCatalog.info(id).defaultModel
    override fun models(id: ProviderId): List<String> = ProviderCatalog.info(id).modelChips
}

class CoreTextTidy : TextTidy {
    override fun tidy(text: String): String = TextCleaner.tidy(text)
}

class CoreSnippetExpander : SnippetExpander {
    override fun expand(text: String, snippets: List<Snippet>): String = Snippets.apply(text, snippets)
}

class CoreHostPolicy : HostPolicy {
    override fun isOfficialHost(url: String): Boolean = url.toHttpUrlOrNull()?.let { BaseUrlPolicy.isOfficialHost(ProviderId.OPENAI, it) } ?: false
}
