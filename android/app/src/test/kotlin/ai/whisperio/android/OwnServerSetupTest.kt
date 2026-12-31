package ai.whisperio.android

import ai.whisperio.android.di.CoreKeyChecker
import ai.whisperio.android.security.InMemorySecretStore
import ai.whisperio.android.settings.KeyEnrollment
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.android.settings.SettingsRepository
import ai.whisperio.core.ProviderId
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/** The address of an own server, checked against a real socket and then saved or not. */
class OwnServerSetupTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @After fun tearDown() = scope.cancel()

    /** Answers one request with [answer] and returns what the request was. */
    private fun serve(answer: String, use: (url: String) -> Unit): List<String> {
        val request = mutableListOf<String>()
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { socket ->
            val worker = thread {
                socket.accept().use { s ->
                    val lines = s.getInputStream().bufferedReader()
                    while (true) request += lines.readLine().takeUnless { it.isNullOrEmpty() } ?: break
                    s.getOutputStream().write(answer.toByteArray())
                }
            }
            use("http://127.0.0.1:${socket.localPort}")
            worker.join(5_000)
        }
        return request
    }

    private fun http(status: String, body: String, header: String = "X: y") =
        "HTTP/1.1 $status\r\n$header\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n$body"

    @Test fun everyAnswerIsNamedAndOnlyARefusedPasswordIsNotSaved() = runBlocking {
        val answers = KeyUi.Valid(serverOnly = true)
        val unclear = KeyUi.Valid(serverOnly = true, checked = false)
        val cases = listOf(
            http("200 OK", """{"data":[]}""") to answers,
            http("401 Unauthorized", "no") to KeyUi.Invalid,
            http("403 Forbidden", "no") to KeyUi.Invalid,
            http("404 Not Found", "{}") to unclear,
            http("500 Server Error", "{}") to unclear,
            http("302 Found", "", "Location: http://127.0.0.1:1/login") to unclear,
            http("200 OK", "<html>Router</html>") to unclear,
        )
        cases.forEachIndexed { i, (answer, expected) ->
            val secrets = InMemorySecretStore()
            val settings = SettingsRepository(
                PreferenceDataStoreFactory.create(scope = scope) { tmp.root.resolve("$i.preferences_pb") }, secrets, FakeCatalog(),
            )
            val enrollment = KeyEnrollment(CoreKeyChecker(), secrets, settings)
            var address = ""
            val request = serve(answer) { url ->
                address = url
                assertEquals(answer, expected, runBlocking { enrollment.validateAndSave(ProviderId.SELFHOSTED, "pw", url) })
            }
            assertEquals("GET /v1/models HTTP/1.1", request.first())
            assertTrue("$request", "Authorization: Bearer pw" in request)
            assertEquals(answer, if (expected == KeyUi.Invalid) null else address, settings.current().baseUrls[ProviderId.SELFHOSTED])
            assertEquals(answer, if (expected == KeyUi.Invalid) null else "pw", secrets.get(ProviderId.SELFHOSTED))

            // The same server, now switched off: nothing is lost, and the user can save it anyway.
            assertTrue(enrollment.validateAndSave(ProviderId.SELFHOSTED, "new", address) is KeyUi.Network)
            assertEquals(if (expected == KeyUi.Invalid) null else "pw", secrets.get(ProviderId.SELFHOSTED))
            assertEquals(KeyUi.Valid(serverOnly = true, checked = false, answered = false), enrollment.saveAnyway("new", address))
            assertEquals("new", secrets.get(ProviderId.SELFHOSTED))
        }
    }
}
