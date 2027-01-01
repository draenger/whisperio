package ai.whisperio.android

import ai.whisperio.android.dictation.DictationError
import ai.whisperio.android.dictation.DictationState
import ai.whisperio.android.history.HistoryStore
import ai.whisperio.android.screenshot.ScreenshotConfig
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.android.ui.common.KeyEntry
import ai.whisperio.android.ui.common.dictationStatusText
import ai.whisperio.android.ui.common.keyUiText
import ai.whisperio.android.ui.history.historyErrorText
import ai.whisperio.core.BaseUrlError
import ai.whisperio.core.ProviderId
import ai.whisperio.core.displayName
import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The words the user gets for a failure. In Polish, so that a raw English message cannot pass unnoticed. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = ScreenshotConfig.PL)
class ErrorTextsTest {
    @get:Rule val rule = createComposeRule()

    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val wait = "Groq error: HTTP 429: Slow down (retry after 20 s)"

    private fun <T> texts(items: List<T>, text: @Composable (T) -> String?): List<String?> {
        val out = arrayOfNulls<String>(items.size)
        rule.setContent { items.forEachIndexed { i, item -> out[i] = text(item) } }
        rule.waitForIdle()
        return out.toList()
    }

    @Test fun theScreenGivesAdviceAndSaysWhenTheRecordingIsLost() {
        val down = app.getString(R.string.error_server_down)
        val cases = listOf(
            DictationState.Error(DictationError.PROVIDER, "OpenAI error: HTTP 503") to down,
            DictationState.Error(DictationError.PROVIDER, "OpenAI error: HTTP 503", audioLost = true) to
                down + " " + app.getString(R.string.error_audio_lost),
            DictationState.Error(DictationError.PROVIDER, wait) to
                app.getString(R.string.error_too_many_requests_seconds, 20),
            DictationState.Error(DictationError.PROVIDER, "Groq error: HTTP 429 (retry after 91 s)") to
                app.getString(R.string.error_too_many_requests_minutes, 2),
            DictationState.Error(DictationError.PROVIDER, "Groq error: HTTP 429 (retry after 3601 s)") to
                app.getString(R.string.error_too_many_requests_later),
            DictationState.Error(DictationError.PROVIDER, "Groq error: HTTP 429: Quota exceeded for metric") to
                app.getString(R.string.error_limit),
            DictationState.Error(DictationError.PROVIDER, "Unexpected response from ${ProviderId.SELFHOSTED.displayName}.") to
                app.getString(R.string.error_own_server_bad_answer),
            DictationState.Error(DictationError.PROVIDER, "${ProviderId.SELFHOSTED.displayName} error: HTTP 401: Invalid API key") to
                app.getString(R.string.error_own_server_key),
        )
        assertEquals(cases.map { it.second }, texts(cases) { dictationStatusText(it.first) })
    }

    @Test fun historyGivesAdviceWithoutATimeThatHasPassed() {
        val lost = app.getString(R.string.error_audio_lost)
        val cases = listOf(
            Triple(wait, true, app.getString(R.string.error_too_many_requests)),
            Triple("OpenAI error: HTTP 503", false, app.getString(R.string.error_server_down) + "\n" + lost),
            Triple(HistoryStore.INTERRUPTED, true, app.getString(R.string.history_interrupted)),
            Triple(DictationError.NO_SPEECH.name, false, app.getString(R.string.error_no_speech)),
        )
        assertEquals(cases.map { it.third }, texts(cases) { historyErrorText(it.first, it.second) })
    }

    @Test fun theKeyDialogSaysWhatHappened() {
        val cases = listOf(
            KeyUi.Valid() to R.string.key_valid,
            KeyUi.Valid(serverOnly = true) to R.string.server_valid,
            KeyUi.Valid(serverOnly = true, checked = false) to R.string.server_unchecked,
            KeyUi.Valid(serverOnly = true, checked = false, answered = false) to R.string.server_saved_offline,
            KeyUi.Network("Failed to connect to /10.0.0.2") to R.string.key_network,
            KeyUi.Unexpected(429) to R.string.error_too_many_requests,
            KeyUi.Unexpected(408) to R.string.error_server_down,
            KeyUi.Unexpected(500) to R.string.error_server_down,
            KeyUi.Unexpected(404) to R.string.key_unexpected,
            KeyUi.InvalidUrl(BaseUrlError.InsecureHttp("example.com").description) to R.string.key_url_insecure,
            KeyUi.InvalidUrl(BaseUrlError.Invalid.description) to R.string.key_invalid_url,
        )
        assertEquals(cases.map { app.getString(it.second) }, texts(cases) { keyUiText(it.first) })
    }

    @Test fun theOwnServerIsNotCalledTheProviderAndADeletedKeyIsExplained() {
        val cases = listOf(
            Triple(KeyUi.Invalid, ProviderId.SELFHOSTED, app.getString(R.string.server_key_invalid)),
            Triple(KeyUi.Invalid, ProviderId.OPENAI, app.getString(R.string.key_invalid)),
            Triple(
                KeyUi.Valid(serverOnly = true, keyDropped = true), ProviderId.SELFHOSTED,
                app.getString(R.string.server_valid) + " " + app.getString(R.string.server_key_dropped),
            ),
        )
        assertEquals(cases.map { it.third }, texts(cases) { keyUiText(it.first, it.second) })
    }

    @Test fun aKeyThatCannotBeSentTurnsTheFieldRed() {
        var ui by mutableStateOf<KeyUi>(KeyUi.BadCharacters)
        rule.setContent {
            MaterialTheme {
                KeyEntry(ProviderId.OPENAI, "\u017c", "", ui, onKeyChange = {}, onBaseUrlChange = {}, onSubmit = {}, onSaveAnyway = {})
            }
        }
        val red = SemanticsMatcher.keyIsDefined(SemanticsProperties.Error)
        assertEquals(1, rule.onAllNodes(red).fetchSemanticsNodes().size)
        ui = KeyUi.Valid(serverOnly = true, checked = false)
        rule.waitForIdle()
        assertEquals(0, rule.onAllNodes(red).fetchSemanticsNodes().size)
    }

    @Test fun onlyAnOwnServerThatDoesNotAnswerCanBeSavedAnyway() {
        var provider by mutableStateOf(ProviderId.SELFHOSTED)
        var ui by mutableStateOf<KeyUi>(KeyUi.Network("refused"))
        var saved = 0
        rule.setContent {
            MaterialTheme {
                KeyEntry(provider, "pw", "http://nas.local", ui, onKeyChange = {}, onBaseUrlChange = {}, onSubmit = {}, onSaveAnyway = { saved++ })
            }
        }
        val button = rule.onNodeWithText(app.getString(R.string.server_save_anyway))
        rule.onNodeWithText(app.getString(R.string.server_offline)).assertExists()
        // The address is in question, not the password.
        val red = rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error)).fetchSemanticsNodes()
        assertEquals(listOf("http://nas.local"), red.map { it.config[SemanticsProperties.EditableText].text })
        button.performClick()
        assertEquals(1, saved)
        for (other in listOf(KeyUi.Invalid, KeyUi.Validating, KeyUi.InvalidUrl("x"), KeyUi.Valid(serverOnly = true))) {
            ui = other
            rule.waitForIdle()
            button.assertDoesNotExist()
        }
        ui = KeyUi.Network("refused")
        provider = ProviderId.OPENAI
        rule.waitForIdle()
        button.assertDoesNotExist()
        rule.onNodeWithText(app.getString(R.string.key_network)).assertExists()
    }
}
