package ai.whisperio.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Every OpenAI model the app names, in one place: when OpenAI retires one, change it here.
 * Dates and replacements: https://developers.openai.com/api/docs/deprecations (read on 2027-01-01).
 */
object OpenAiModels {
    const val SPEECH = "gpt-transcribe"

    /** Used once when the new one is refused, as long as it exists. */
    const val OLD_SPEECH = "gpt-4o-transcribe"

    /** 2027-02-26 00:00 UTC. */
    const val OLD_SPEECH_ENDS = 1_803_600_000_000L

    /** What a server with the same interface at another address is asked for when no model is set. */
    const val ELSEWHERE = "whisper-1"

    /** Offered only for such a server. */
    val chipsElsewhere = listOf(ELSEWHERE, OLD_SPEECH, "gpt-4o-mini-transcribe")

    private val retired = Regex("""(whisper-1|gpt-4o(-mini)?-transcribe(-diarize)?)(-\d{4}-\d\d-\d\d)?""")

    /**
     * OpenAI itself, not another server the user entered. Also by region, as in eu.api.openai.com:
     * https://developers.openai.com/api/docs/guides/data-residency (read on 2027-01-01).
     */
    fun isOpenAi(baseUrl: String?): Boolean =
        baseUrl.isNullOrBlank() || ".${baseUrl.trim().toHttpUrlOrNull()?.host}".endsWith(".api.openai.com")

    /** The saved model, its replacement when OpenAI retires it, or the default. On another server the name stays. */
    fun current(saved: String, atOpenAi: Boolean): String {
        val model = saved.trim()
        if (!atOpenAi) return model.ifEmpty { ELSEWHERE }
        return if (model.isEmpty() || retired.matches(model)) SPEECH else model
    }
}
