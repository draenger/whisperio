package ai.whisperio.android

import ai.whisperio.android.dictation.DictationError
import ai.whisperio.android.dictation.DictationState
import ai.whisperio.android.screenshot.ScreenshotConfig
import ai.whisperio.android.ui.common.dictationStatusText
import ai.whisperio.android.ui.history.historyErrorText
import ai.whisperio.core.AssemblyAiProvider
import ai.whisperio.core.DeepgramProvider
import ai.whisperio.core.ElevenLabsProvider
import ai.whisperio.core.GroqProvider
import ai.whisperio.core.MistralProvider
import ai.whisperio.core.OpenAiProvider
import ai.whisperio.core.SelfHostedProvider
import ai.whisperio.core.TranscriptionProvider
import ai.whisperio.core.TranscriptionRequest
import android.app.Application
import androidx.compose.ui.test.junit4.createComposeRule
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Every status with every kind of answer from every provider: the user always gets advice, never raw text. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = ScreenshotConfig.EN)
open class ProviderErrorGridTest {
    @get:Rule val rule = createComposeRule()
    @get:Rule val tmp = TemporaryFolder()

    private var status = 0
    private var body = ""
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(status).message("")
            .body(body.toResponseBody()).build()
    }.build()

    private val url = "http://localhost/v1"
    private val senders: List<TranscriptionProvider> = listOf(
        OpenAiProvider("sk-1", "m", client = client), OpenAiProvider("sk-1", "m", url, client),
        GroqProvider("k-1", "m", url, client), MistralProvider("k-1", "m", url, client),
        ElevenLabsProvider("k-1", "m", url, client), DeepgramProvider("k-1", "m", url, client),
        AssemblyAiProvider("k-1", "m", url, client), SelfHostedProvider(url, "pw", "m", client),
    )

    private val statuses = listOf(200, 302, 400, 401, 402, 403, 404, 408, 413, 415, 422, 429, 500, 502, 503, 529)

    /** true = the text can only mean that the account is empty. */
    private val answers = listOf(
        "" to false,
        "<html><head><title>502</title></head><body><h1>Bad gateway</h1></body></html>" to false,
        """{"error":{"message":"Something is wrong","type":"x","code":null}}""" to false,
        """{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","code":"insufficient_quota"}}""" to true,
        """{"detail":{"status":"quota_exceeded","message":"This request exceeds your quota of 10000. You have 0 credits remaining."}}""" to true,
        """{"err_code":"ASR_PAYMENT_REQUIRED","err_msg":"Project does not have enough credits"}""" to true,
        """{"message":"Requests rate limit exceeded"}""" to false,
        """{"error":{"message":"Rate limit reached for model in organization on requests per minute (RPM): Limit 20, Used 20."}}""" to false,
        """{"error":"Quota exceeded for quota metric 'Requests' and limit 'Requests per day'"}""" to false,
        """{"error":"You exceeded your current quota of 60 requests this minute"}""" to false,
        """{"unknown":[1,2,{"a":"b"}]}""" to false,
        """[{"loc":["body","file"],"msg":"field required"}]""" to false,
        "Disk quota exceeded on /dev/sda1" to false,
    )

    @Test fun everyAnswerLeadsToAdvice() {
        val app: Application = RuntimeEnvironment.getApplication()
        class Case(val name: String, val status: Int, val money: Boolean, val message: String)
        val cases = senders.flatMap { p ->
            statuses.flatMap { code ->
                answers.map { (text, money) ->
                    status = code
                    body = text
                    val request = TranscriptionRequest(tmp.root.resolve("a.m4a").apply { writeText("x") }, "en")
                    val message = runCatching { runBlocking { p.transcribe(request) } }.exceptionOrNull()!!.message!!
                    Case("${p.id} $code $text", code, money, message)
                }
            }
        }
        val screen = arrayOfNulls<String>(cases.size)
        val history = arrayOfNulls<String>(cases.size)
        rule.setContent {
            cases.forEachIndexed { i, c ->
                screen[i] = dictationStatusText(DictationState.Error(DictationError.PROVIDER, c.message))
                history[i] = historyErrorText(c.message, audioKept = true)
            }
        }
        rule.waitForIdle()

        val advice = listOf(
            R.string.error_key_rejected, R.string.error_no_credit, R.string.error_limit, R.string.error_no_access,
            R.string.error_not_found, R.string.error_too_large, R.string.error_too_many_requests, R.string.error_rejected,
            R.string.error_server_down, R.string.error_bad_answer, R.string.error_own_server_failed, R.string.error_own_server_bad_answer,
            R.string.error_own_server_key,
        ).map(app::getString).toSet()
        val noCredit = app.getString(R.string.error_no_credit)
        val wrong = cases.indices.mapNotNull { i ->
            val c = cases[i]
            // ElevenLabs, OpenAI and others report an empty account with one of these, everything else is another trouble.
            val empty = c.status == 402 || (c.money && c.status in setOf(400, 401, 403, 429))
            val problem = when {
                screen[i] !in advice || history[i] !in advice -> "raw text"
                screen[i] != history[i] -> "history differs"
                (screen[i] == noCredit) && !empty -> "false: no credit"
                (screen[i] != noCredit) && empty -> "missed: no credit"
                else -> null
            }
            problem?.let { "$it | ${c.name} -> ${screen[i]}" }
        }
        println("error cases: ${cases.size}, wrong: ${wrong.size}")
        assertEquals("${wrong.size} of ${cases.size}", "", wrong.joinToString("\n"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = ScreenshotConfig.PL)
class ProviderErrorGridPlTest : ProviderErrorGridTest()
