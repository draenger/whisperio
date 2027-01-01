package ai.whisperio.android

import ai.whisperio.android.dictation.DictationState
import ai.whisperio.android.history.Recording
import ai.whisperio.android.history.RecordingSource
import ai.whisperio.android.history.RecordingStatus
import ai.whisperio.android.ime.ImePanel
import ai.whisperio.android.ime.ImePanelActions
import ai.whisperio.android.ime.ImePanelState
import ai.whisperio.android.screenshot.ScreenshotConfig
import ai.whisperio.android.settings.AppSettings
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.android.settings.ProviderSlot
import ai.whisperio.android.ui.history.HistoryDetailActions
import ai.whisperio.android.ui.history.HistoryDetailScreen
import ai.whisperio.android.ui.onboarding.OnboardingActions
import ai.whisperio.android.ui.onboarding.OnboardingScreen
import ai.whisperio.android.ui.onboarding.OnboardingState
import ai.whisperio.android.ui.onboarding.OnboardingStep
import ai.whisperio.android.ui.settings.KeyDialogBody
import ai.whisperio.android.ui.settings.KeyDialogState
import ai.whisperio.android.ui.settings.SettingsActions
import ai.whisperio.android.ui.settings.SettingsScreen
import ai.whisperio.android.ui.settings.SettingsUiState
import ai.whisperio.core.ProviderId
import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The error texts and the "Save anyway" button where the user meets them: on the whole screens. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = ScreenshotConfig.PL + "-w411dp-h914dp")
class ErrorScreensTest {
    @get:Rule val rule = createComposeRule()
    private val app: Application get() = RuntimeEnvironment.getApplication()

    private fun show(content: @Composable () -> Unit) = rule.setContent { MaterialTheme { content() } }

    @Test fun aFailedRecordingInTheHistoryGivesAdviceAndSaysThatItWasNotKept() {
        val rec = Recording(
            id = "r", createdAt = 0, durationMs = 1_000, status = RecordingStatus.FAILED, provider = "openai", model = "m",
            language = "auto", transcript = null, error = "OpenAI error: HTTP 503", audioPath = null, source = RecordingSource.APP, inserted = null,
        )
        show { HistoryDetailScreen(rec, object : HistoryDetailActions {}) }
        rule.onNodeWithText(app.getString(R.string.error_server_down) + "\n" + app.getString(R.string.error_audio_lost)).assertExists()
    }

    @Test fun theFirstSetupCanSaveAServerThatIsSwitchedOff() {
        var saved = 0
        val state = OnboardingState(OnboardingStep.PROVIDER, provider = ProviderId.SELFHOSTED, baseUrl = "http://nas.local", keyUi = KeyUi.Network("refused"))
        show { OnboardingScreen(state, object : OnboardingActions { override fun onSaveAnyway() { saved++ } }) }
        rule.onNodeWithText(app.getString(R.string.server_save_anyway)).performScrollTo().performClick()
        assertEquals(1, saved)
    }

    @Test fun theKeyDialogCanSaveAServerThatIsSwitchedOff() {
        var saved = 0
        val dialog = KeyDialogState(ProviderId.SELFHOSTED, baseUrl = "http://nas.local", ui = KeyUi.Network("refused"))
        show { KeyDialogBody(dialog, object : SettingsActions { override fun onKeyDialogSaveAnyway() { saved++ } }) }
        rule.onNodeWithText(app.getString(R.string.server_save_anyway)).performClick()
        assertEquals(1, saved)
    }

    @Test fun theKeyDialogSaysThatTheOwnServerRefusedTheKey() {
        show { KeyDialogBody(KeyDialogState(ProviderId.SELFHOSTED, baseUrl = "http://nas.local", ui = KeyUi.Invalid), object : SettingsActions {}) }
        rule.onNodeWithText(app.getString(R.string.server_key_invalid)).assertExists()
    }

    @Test fun theSettingsSayThatTheOwnServerRefusedTheKey() {
        val state = SettingsUiState(
            settings = AppSettings(order = listOf(ProviderSlot(ProviderId.SELFHOSTED, "whisper-1"))),
            keyChecks = mapOf(ProviderId.SELFHOSTED to KeyUi.Invalid),
        )
        show { SettingsScreen(state, object : SettingsActions {}) }
        rule.onNodeWithText(app.getString(R.string.server_key_invalid)).assertExists()
    }

    @Test fun rowsOfChipsInTheFirstSetupDoNotTouch() {
        show { OnboardingScreen(OnboardingState(OnboardingStep.PROVIDER), object : OnboardingActions {}) }
        assertChipRowsApart(1)
    }

    @Test fun rowsOfLanguagesInTheFirstSetupDoNotTouch() {
        show { OnboardingScreen(OnboardingState(OnboardingStep.LANGUAGE), object : OnboardingActions {}) }
        assertChipRowsApart(1)
    }

    @Test fun rowsOfChipsInTheSettingsDoNotTouch() {
        show { SettingsScreen(settings(), object : SettingsActions {}) }
        assertChipRowsApart(2)
    }

    @Test fun rowsOfLanguagesOnTheKeyboardDoNotTouch() {
        val actions = ImePanelActions({}, {}, {}, {}, {}, {}, {})
        show { ImePanel(ImePanelState(DictationState.Idle, false, false, "OpenAI", language = "pl"), actions, initialLanguagePickerOpen = true) }
        assertChipRowsApart(1)
    }

    private fun settings() = SettingsUiState(
        settings = AppSettings(order = listOf(ProviderSlot(ProviderId.OPENAI, "whisper-1"))),
        models = mapOf(ProviderId.OPENAI to listOf("whisper-1", "a-model-with-a-long-name-1", "a-model-with-a-long-name-2")),
    )

    /** Chips one below the other are at least 8 dp apart. [min] = how many such gaps there are at least. */
    private fun assertChipRowsApart(min: Int) {
        val chip = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Checkbox)
        val rows = rule.onAllNodes(chip).fetchSemanticsNodes().map { it.positionInRoot.y to it.positionInRoot.y + it.size.height }.distinct().sortedBy { it.first }
        val gaps = rows.zipWithNext { above, below -> (below.first - above.second) / rule.density.density }
        assertTrue("$gaps", gaps.size >= min && gaps.all { it >= 7.5f })
    }
}
