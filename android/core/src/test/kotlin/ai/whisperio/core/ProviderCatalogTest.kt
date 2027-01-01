package ai.whisperio.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ProviderCatalogTest {
    @Test fun coversEveryProviderOnceWithDefaultFirstInChips() {
        assertEquals(ProviderId.entries.toSet(), ProviderCatalog.all.map { it.id }.toSet())
        assertEquals(ProviderId.entries.size, ProviderCatalog.all.size)
        for (info in ProviderCatalog.all) assertEquals(info.defaultModel, info.modelChips.first(), info.id.wire)
    }

    @Test fun contractDefaults() {
        assertEquals("gpt-transcribe", ProviderCatalog.info(ProviderId.OPENAI).defaultModel)
        assertEquals("whisper-large-v3-turbo", ProviderCatalog.info(ProviderId.GROQ).defaultModel)
        assertEquals("voxtral-small-transcribe-3", ProviderCatalog.info(ProviderId.MISTRAL).defaultModel)
        assertEquals("scribe_v1", ProviderCatalog.info(ProviderId.ELEVENLABS).defaultModel)
        assertEquals("nova-3", ProviderCatalog.info(ProviderId.DEEPGRAM).defaultModel)
        assertEquals("universal-2", ProviderCatalog.info(ProviderId.ASSEMBLYAI).defaultModel)
        assertFalse(ProviderCatalog.info(ProviderId.GROQ).modelChips.any { it.startsWith("distil") })
    }

    @Test fun savedModelsThatAreGoneAreReplaced() {
        fun now(id: ProviderId, saved: String, url: String? = null) = ProviderCatalog.currentModel(id, saved, url)
        for (old in listOf("whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe")) {
            assertEquals("gpt-transcribe", now(ProviderId.OPENAI, old))
            assertEquals("gpt-transcribe", now(ProviderId.OPENAI, old, "https://api.openai.com/v1"))
            assertEquals(old, now(ProviderId.OPENAI, old, "https://proxy.example/v1"))
            assertEquals(old, now(ProviderId.SELFHOSTED, old))
        }
        assertEquals("some-newer-model", now(ProviderId.OPENAI, "some-newer-model"))
        assertEquals("voxtral-mini-transcribe-3", now(ProviderId.MISTRAL, "voxtral-mini-latest"))
        assertEquals("universal-2", now(ProviderId.ASSEMBLYAI, "best"))
        assertEquals("nova-2", now(ProviderId.DEEPGRAM, "nova-2"))
    }

    @Test fun onlyOpenAiItselfIsOpenAi() {
        for (url in listOf(null, "", "https://api.openai.com/v1", "https://API.OpenAI.com", "https://eu.api.openai.com/v1")) assertTrue(OpenAiModels.isOpenAi(url), url)
        for (url in listOf("https://api.openai.com.example.com", "https://myapi.openai.com.example.com", "https://notapi.openai.com", "http://192.168.1.2:8080/v1", "nonsense")) assertFalse(OpenAiModels.isOpenAi(url), url)
    }

    @Test fun vocabularyFlagMatchesWhatProvidersSend() {
        val sends = ProviderCatalog.all.filter { it.usesVocabulary }.map { it.id }.toSet()
        assertEquals(setOf(ProviderId.OPENAI, ProviderId.GROQ, ProviderId.ELEVENLABS), sends)
    }

    @Test fun everyChipIsAcceptedByItsProviderAlias() {
        assertTrue(ProviderCatalog.info(ProviderId.DEEPGRAM).modelChips.contains("whisper-cloud"))
        assertEquals("whisper-large", DeepgramProvider("k", "whisper-cloud").apiModel())
    }

    @Test fun uploadLimitsFollowContract() {
        val mib = 1024L * 1024
        assertEquals(25 * mib, ProviderCatalog.info(ProviderId.OPENAI).maxUploadBytes)
        assertEquals(25 * mib, ProviderCatalog.info(ProviderId.GROQ).maxUploadBytes)
        assertEquals(25 * mib, ProviderCatalog.info(ProviderId.MISTRAL).maxUploadBytes)
        assertEquals(100 * mib, ProviderCatalog.info(ProviderId.ELEVENLABS).maxUploadBytes)
        assertEquals(100 * mib, ProviderCatalog.info(ProviderId.DEEPGRAM).maxUploadBytes)
        assertEquals(100 * mib, ProviderCatalog.info(ProviderId.ASSEMBLYAI).maxUploadBytes)
        assertEquals(null, ProviderCatalog.info(ProviderId.SELFHOSTED).maxUploadBytes)
    }
}
