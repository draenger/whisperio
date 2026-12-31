package ai.whisperio.android.screenshot

import ai.whisperio.android.dictate.DictateScreen
import ai.whisperio.android.dictation.DictationError
import ai.whisperio.android.dictation.DictationState
import ai.whisperio.android.history.Recording
import ai.whisperio.android.history.RecordingSource
import ai.whisperio.android.ime.ImePanel
import ai.whisperio.android.ime.ImePanelActions
import ai.whisperio.android.ime.ImePanelState
import ai.whisperio.android.settings.AppSettings
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.android.settings.ProviderSlot
import ai.whisperio.android.ui.common.KeyEntry
import ai.whisperio.android.ui.history.HistoryDetailActions
import ai.whisperio.android.ui.history.HistoryDetailScreen
import ai.whisperio.android.ui.history.HistoryFilters
import ai.whisperio.android.ui.history.HistoryListScreen
import ai.whisperio.android.ui.history.PlayerUi
import ai.whisperio.android.ui.history.RetryChoiceUi
import ai.whisperio.android.ui.history.RetryWithUi
import ai.whisperio.android.ui.home.HomeActions
import ai.whisperio.android.ui.home.HomeScreen
import ai.whisperio.android.ui.home.HomeState
import ai.whisperio.android.ui.settings.KeyDialogState
import ai.whisperio.android.ui.settings.PRIVACY_SECTION_TAG
import ai.whisperio.android.ui.settings.SettingsActions
import ai.whisperio.android.ui.settings.SettingsScreen
import ai.whisperio.android.ui.settings.SettingsUiState
import ai.whisperio.core.ProviderId
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import ai.whisperio.android.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.ZoneOffset

private const val PHONE = ScreenshotConfig.PHONE

@Composable
private fun DictateFixture(s: DictationState, setup: Boolean = false) =
    DictateScreen(s, {}, {}, {}, {}, {}, needsSetup = setup)

@Composable
private fun PlayerFixture(
    playing: Boolean = false,
    positionMs: Int = 0,
    playerEnabled: Boolean = true,
    player: Boolean = true,
    audioAvailable: Boolean = true,
    menuOpen: Boolean = false,
    choices: List<RetryChoiceUi> = listOf(
        RetryChoiceUi(ProviderId.OPENAI, "OpenAI", "whisper-1"),
        RetryChoiceUi(ProviderId.GROQ, "Groq", "whisper-large-v3-turbo"),
    ),
) = HistoryDetailScreen(
    rec = Fx.done,
    actions = object : HistoryDetailActions {},
    player = PlayerUi(playing, positionMs, 12_000, playerEnabled, onToggle = {}, onSeek = {}).takeIf { player },
    retryWith = RetryWithUi(choices, audioAvailable),
    initialRetryMenuOpen = menuOpen,
)

/** Fixed clock and zone: day headers (Today / Yesterday / date) must not depend on the wall clock. */
@Composable
private fun HistoryFixture(
    items: List<Recording> = Fx.all + Fx.notInserted + Fx.week,
    initial: HistoryFilters = HistoryFilters(),
    selection: Set<String> = emptySet(),
) = HistoryListScreen(
    items, onOpen = {}, now = Fx.NOW, zone = ZoneOffset.UTC, initial = initial, initialSelection = selection,
)

private val settingsFixture = AppSettings(
    order = listOf(
        ProviderSlot(ProviderId.OPENAI, "whisper-1"),
        ProviderSlot(ProviderId.GROQ, "whisper-large-v3-turbo"),
        ProviderSlot(ProviderId.SELFHOSTED, "whisper-1"),
    ),
    cloudConsentGranted = true,
    cleanupEnabled = true,
    autoStopSeconds = 10,
    vocabulary = "Whisperio, Kasprzyk",
    language = "pl",
    onboardingDone = true,
)

private val modelsFixture = mapOf(
    ProviderId.OPENAI to listOf("whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"),
    ProviderId.GROQ to listOf("whisper-large-v3-turbo", "whisper-large-v3"),
    ProviderId.SELFHOSTED to listOf("whisper-1"),
)

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.EN)
open class HomeSnapshotTest {
    @get:Rule val rule = createComposeRule()
    private val noop = object : HomeActions {}

    @Test @Config(qualifiers = PHONE)
    fun idle() = rule.snapshot("home_idle") {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1"), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun idleDark() = rule.snapshot("home_idle", dark = true) {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1"), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun recording() = rule.snapshot("home_recording") {
        HomeScreen(
            HomeState(DictationState.Recording(0.6f, 7_000, false, RecordingSource.APP), Fx.all, providerLabel = "OpenAI - whisper-1"),
            noop,
        )
    }

    @Test @Config(qualifiers = PHONE)
    fun done() = rule.snapshot("home_done") {
        HomeScreen(HomeState(DictationState.Done(Fx.done.transcript!!, "r1", RecordingSource.APP), Fx.all, providerLabel = "OpenAI - whisper-1"), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptCard() = rule.snapshot("home_encrypt_card") {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1", encryptCard = true), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptCardDark() = rule.snapshot("home_encrypt_card", dark = true) {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1", encryptCard = true), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptCardBusy() = rule.snapshot("home_encrypt_card_busy") {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1", encryptBusy = true), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptLocked() = rule.snapshot("home_encrypt_locked") {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1", encryptLockedBanner = true), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun setupNeeded() = rule.snapshot("home_setup_needed") {
        HomeScreen(HomeState(setupNeeded = true), noop)
    }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun idleTablet() = rule.snapshot("home_idle_tablet") {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1"), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun idleFontScale2() = rule.snapshot("home_idle_font2", fontScale = 2f) {
        HomeScreen(HomeState(recent = Fx.all, providerLabel = "OpenAI - whisper-1"), noop)
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.PL)
class HomeSnapshotPlTest : HomeSnapshotTest()

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.EN)
open class HistorySnapshotTest {
    @get:Rule val rule = createComposeRule()

    @Test @Config(qualifiers = PHONE)
    fun list() = rule.snapshot("history_list") { HistoryFixture() }

    @Test @Config(qualifiers = PHONE)
    fun listDark() = rule.snapshot("history_list", dark = true) { HistoryFixture() }

    @Test @Config(qualifiers = PHONE)
    fun empty() = rule.snapshot("history_empty") { HistoryFixture(items = emptyList()) }

    @Test @Config(qualifiers = PHONE)
    fun listSearch() = rule.snapshot("history_list_search") {
        HistoryFixture(initial = HistoryFilters(query = Loc.t("invoice", "fakturę")))
    }

    @Test @Config(qualifiers = PHONE)
    fun listSearchNoResults() = rule.snapshot("history_list_search_empty") {
        HistoryFixture(initial = HistoryFilters(query = "zzz"))
    }

    @Test @Config(qualifiers = PHONE)
    fun listChips() = rule.snapshot("history_list_chips") {
        HistoryFixture(initial = HistoryFilters(sources = setOf(RecordingSource.KEYBOARD, RecordingSource.TILE)))
    }

    @Test @Config(qualifiers = PHONE)
    fun listChipsFailedDark() = rule.snapshot("history_list_chips_failed", dark = true) {
        HistoryFixture(initial = HistoryFilters(failedOnly = true))
    }

    @Test @Config(qualifiers = PHONE)
    fun listSelection() = rule.snapshot("history_list_selection") { HistoryFixture(selection = setOf("r1", "r3")) }

    @Test @Config(qualifiers = PHONE)
    fun listSelectionDark() = rule.snapshot("history_list_selection", dark = true) { HistoryFixture(selection = setOf("r1", "r3")) }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun listSearchTablet() = rule.snapshot("history_list_search_tablet") {
        HistoryFixture(initial = HistoryFilters(query = Loc.t("invoice", "fakturę"), sources = setOf(RecordingSource.KEYBOARD)))
    }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun listSelectionTablet() = rule.snapshot("history_list_selection_tablet") { HistoryFixture(selection = setOf("r2")) }

    @Test @Config(qualifiers = PHONE)
    fun listChipsFontScale2() = rule.snapshot("history_list_chips_font2", fontScale = 2f) {
        HistoryFixture(initial = HistoryFilters(query = Loc.t("invoice", "fakturę"), sources = setOf(RecordingSource.KEYBOARD)))
    }

    @Test @Config(qualifiers = PHONE)
    fun listSelectionFontScale2() = rule.snapshot("history_list_selection_font2", fontScale = 2f) {
        HistoryFixture(selection = setOf("r1", "r3"))
    }

    @Test @Config(qualifiers = PHONE)
    fun detail() = rule.snapshot("history_detail") { HistoryDetailScreen(Fx.notInserted, object : HistoryDetailActions {}) }

    @Test @Config(qualifiers = PHONE)
    fun detailFailedDark() = rule.snapshot("history_detail_failed", dark = true) {
        HistoryDetailScreen(Fx.failed, object : HistoryDetailActions {})
    }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun listTablet() = rule.snapshot("history_list_tablet") { HistoryFixture() }

    @Test @Config(qualifiers = PHONE)
    fun listFontScale2() = rule.snapshot("history_list_font2", fontScale = 2f) { HistoryFixture() }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun detailTablet() = rule.snapshot("history_detail_tablet") { HistoryDetailScreen(Fx.notInserted, object : HistoryDetailActions {}) }

    @Test @Config(qualifiers = PHONE)
    fun detailFontScale2() = rule.snapshot("history_detail_font2", fontScale = 2f) {
        HistoryDetailScreen(Fx.notInserted, object : HistoryDetailActions {})
    }

    @Test @Config(qualifiers = PHONE)
    fun detailPlayer() = rule.snapshot("history_detail_player") { PlayerFixture() }

    @Test @Config(qualifiers = PHONE)
    fun detailPlayerPlayingDark() = rule.snapshot("history_detail_player_playing", dark = true) {
        PlayerFixture(playing = true, positionMs = 4_000)
    }

    @Test @Config(qualifiers = PHONE)
    fun detailPlayerDisabledWhileRecording() = rule.snapshot("history_detail_player_recording") {
        PlayerFixture(playerEnabled = false)
    }

    @Test @Config(qualifiers = PHONE)
    fun detailRetryMenuOpen() = rule.snapshot("history_detail_retry_menu") { PlayerFixture(menuOpen = true) }

    @Test @Config(qualifiers = PHONE)
    fun detailRetryNoAudio() = rule.snapshot("history_detail_retry_no_audio") {
        PlayerFixture(player = false, audioAvailable = false)
    }

    @Test @Config(qualifiers = PHONE)
    fun detailRetryNoProviders() = rule.snapshot("history_detail_retry_none") { PlayerFixture(choices = emptyList()) }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun detailPlayerTablet() = rule.snapshot("history_detail_player_tablet") { PlayerFixture() }

    @Test @Config(qualifiers = PHONE)
    fun detailPlayerFontScale2() = rule.snapshot("history_detail_player_font2", fontScale = 2f) { PlayerFixture() }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.PL)
class HistorySnapshotPlTest : HistorySnapshotTest()

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.EN)
open class SettingsSnapshotTest {
    @get:Rule val rule = createComposeRule()
    private val noop = object : SettingsActions {}

    private fun state(
        customHost: Boolean = false,
        dialog: KeyDialogState? = null,
        perApp: Boolean = false,
        appLanguageCount: Int = 0,
    ) = SettingsUiState(
        settings = if (customHost) settingsFixture.copy(baseUrls = mapOf(ProviderId.OPENAI to "http://192.168.1.20:8000/v1")) else settingsFixture.copy(perAppLanguage = perApp),
        appLanguageCount = appLanguageCount,
        configured = setOf(ProviderId.OPENAI),
        lost = setOf(ProviderId.GROQ),
        models = modelsFixture,
        customHost = customHost,
        keyDialog = dialog,
    )

    @Test @Config(qualifiers = PHONE)
    fun light() = rule.snapshot("settings") { SettingsScreen(state(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun dark() = rule.snapshot("settings", dark = true) { SettingsScreen(state(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun perAppLanguage() = rule.snapshot("settings_per_app_language") {
        SettingsScreen(state(perApp = true, appLanguageCount = 3), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun perAppLanguageEmpty() = rule.snapshot("settings_per_app_language_empty") {
        SettingsScreen(state(perApp = true), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun perAppLanguageFontScale2() = rule.snapshot("settings_per_app_language_font2", fontScale = 2f) {
        SettingsScreen(state(perApp = true, appLanguageCount = 12), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun customHost() = rule.snapshot("settings_custom_host") { SettingsScreen(state(customHost = true), noop) }

    @Test @Config(qualifiers = PHONE)
    // AlertDialog opens a separate window that never idles under Robolectric and that onRoot()
    // cannot capture, so the dialog body (the same KeyEntry the dialog hosts) is rendered inline.
    fun keyDialog() = rule.snapshot("settings_key_dialog") {
        Card(Modifier.padding(24.dp)) {
            KeyEntry(
                provider = ProviderId.GROQ, key = "gsk_example", baseUrl = "", ui = KeyUi.Invalid,
                onKeyChange = {}, onBaseUrlChange = {}, onSubmit = {}, onSaveAnyway = {}, modifier = Modifier.padding(24.dp),
            )
        }
    }

    @Test @Config(qualifiers = PHONE)
    fun ownServerOffline() = ownServerDialog("settings_own_server_offline", KeyUi.Network("refused"))

    @Test @Config(qualifiers = PHONE)
    fun ownServerSavedOffline() =
        ownServerDialog("settings_own_server_saved_offline", KeyUi.Valid(serverOnly = true, checked = false, answered = false))

    private fun ownServerDialog(name: String, ui: KeyUi) = rule.snapshot(name) {
        Card(Modifier.padding(24.dp)) {
            KeyEntry(
                provider = ProviderId.SELFHOSTED, key = if (ui is KeyUi.Valid) "" else "example", baseUrl = "http://nas.local:9000/v1", ui = ui,
                onKeyChange = {}, onBaseUrlChange = {}, onSubmit = {}, onSaveAnyway = {}, modifier = Modifier.padding(24.dp),
            )
        }
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptOn() = rule.snapshot("settings_encrypt_on") {
        SettingsScreen(state().let { it.copy(settings = it.settings.copy(encryptHistory = true)) }, noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun encryptBusy() = rule.snapshot("settings_encrypt_busy") { SettingsScreen(state().copy(encryptBusy = true), noop) }

    // The tests above capture the top of Settings; these scroll the whole Privacy section (with the encrypt switch) into view.
    // performScrollTo() scrolls minimally, so scroll to the section title first and then to its last item (Delete recordings).
    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.scrollPrivacyIntoView() {
        onNodeWithTag(PRIVACY_SECTION_TAG).performScrollTo()
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        onNodeWithText(ctx.getString(R.string.settings_delete_audio)).performScrollTo()
    }

    @Test @Config(qualifiers = PHONE)
    fun privacySection() = rule.snapshot(
        "settings_privacy",
        beforeCapture = { scrollPrivacyIntoView() },
    ) { SettingsScreen(state(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun privacySectionEncryptOn() = rule.snapshot(
        "settings_privacy_encrypt_on",
        beforeCapture = { scrollPrivacyIntoView() },
    ) { SettingsScreen(state().let { it.copy(settings = it.settings.copy(encryptHistory = true)) }, noop) }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun tablet() = rule.snapshot("settings_tablet") { SettingsScreen(state(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun fontScale2() = rule.snapshot("settings_font2", fontScale = 2f) { SettingsScreen(state(), noop) }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.PL)
class SettingsSnapshotPlTest : SettingsSnapshotTest()

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.EN)
open class ImePanelSnapshotTest {
    @get:Rule val rule = createComposeRule()

    private val noop = ImePanelActions({}, {}, {}, {}, {}, {}, {})
    private fun st(
        d: DictationState = DictationState.Idle,
        password: Boolean = false,
        setup: Boolean = false,
        language: String = "auto",
    ) = ImePanelState(d, password, setup, "OpenAI - whisper-1", language = language)

    private val rec = DictationState.Recording(0.55f, 8_000, false, RecordingSource.KEYBOARD)

    @Test @Config(qualifiers = PHONE)
    fun idle() = rule.snapshot("ime_idle") { ImePanel(st(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun idleDark() = rule.snapshot("ime_idle", dark = true) { ImePanel(st(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun languageChip() = rule.snapshot("ime_language_chip") { ImePanel(st(language = "pl"), noop) }

    @Test @Config(qualifiers = PHONE)
    fun languageChipDark() = rule.snapshot("ime_language_chip", dark = true) { ImePanel(st(language = "en"), noop) }

    @Test @Config(qualifiers = PHONE)
    fun languagePicker() = rule.snapshot("ime_language_picker") {
        ImePanel(st(language = "pl"), noop, initialLanguagePickerOpen = true)
    }

    @Test @Config(qualifiers = PHONE)
    fun languageChipFontScale2() = rule.snapshot("ime_language_chip_font2", fontScale = 2f) {
        ImePanel(st(language = "pl"), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun recording() = rule.snapshot("ime_recording") { ImePanel(st(rec), noop) }

    @Test @Config(qualifiers = PHONE)
    fun recordingDark() = rule.snapshot("ime_recording", dark = true) { ImePanel(st(rec), noop) }

    @Test @Config(qualifiers = PHONE)
    fun transcribing() = rule.snapshot("ime_transcribing") { ImePanel(st(DictationState.Transcribing(RecordingSource.KEYBOARD)), noop) }

    @Test @Config(qualifiers = PHONE)
    fun error() = rule.snapshot("ime_error") {
        ImePanel(st(DictationState.Error(DictationError.PROVIDER, "HTTP 401: Incorrect API key provided.")), noop)
    }

    @Test @Config(qualifiers = PHONE)
    fun silentMic() = rule.snapshot("ime_silent_mic") { ImePanel(st(DictationState.Error(DictationError.SILENT_MIC)), noop) }

    @Test @Config(qualifiers = PHONE)
    fun passwordField() = rule.snapshot("ime_password") { ImePanel(st(password = true), noop) }

    @Test @Config(qualifiers = PHONE)
    fun setupNeeded() = rule.snapshot("ime_setup_needed") { ImePanel(st(setup = true), noop) }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun tablet() = rule.snapshot("ime_tablet_idle") { ImePanel(st(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun fontScale2Idle() = rule.snapshot("ime_font2_idle", fontScale = 2f) { ImePanel(st(), noop) }

    @Test @Config(qualifiers = PHONE)
    fun fontScale2Error() = rule.snapshot("ime_font2_error", fontScale = 2f) {
        ImePanel(st(DictationState.Error(DictationError.NO_KEY)), noop)
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.PL)
class ImePanelSnapshotPlTest : ImePanelSnapshotTest()

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.EN)
open class DictateSnapshotTest {
    @get:Rule val rule = createComposeRule()

    @Test @Config(qualifiers = PHONE)
    fun recording() = rule.snapshot("dictate_recording") {
        DictateFixture(DictationState.Recording(0.5f, 4_000, false, RecordingSource.TILE))
    }

    @Test @Config(qualifiers = PHONE)
    fun transcribing() = rule.snapshot("dictate_transcribing") { DictateFixture(DictationState.Transcribing(RecordingSource.TILE)) }

    @Test @Config(qualifiers = PHONE)
    fun done() = rule.snapshot("dictate_done") { DictateFixture(DictationState.Done(Fx.doneTile.transcript!!, "r2", RecordingSource.TILE)) }

    @Test @Config(qualifiers = PHONE)
    fun doneDark() = rule.snapshot("dictate_done", dark = true) {
        DictateFixture(DictationState.Done(Fx.doneTile.transcript!!, "r2", RecordingSource.TILE))
    }

    @Test @Config(qualifiers = PHONE)
    fun errorSetup() = rule.snapshot("dictate_error_setup") { DictateFixture(DictationState.Error(DictationError.NO_KEY), setup = true) }

    @Test @Config(qualifiers = ScreenshotConfig.TABLET)
    fun tablet() = rule.snapshot("dictate_tablet") {
        DictateFixture(DictationState.Recording(0.5f, 4_000, false, RecordingSource.TILE))
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = ScreenshotConfig.PL)
class DictateSnapshotPlTest : DictateSnapshotTest()
