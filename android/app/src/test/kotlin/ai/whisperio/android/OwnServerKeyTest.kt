package ai.whisperio.android

import ai.whisperio.android.di.CoreKeyChecker
import ai.whisperio.android.di.CoreTranscriber
import ai.whisperio.android.dictation.singleProviderChain
import ai.whisperio.android.security.InMemorySecretStore
import ai.whisperio.android.security.SecretStore
import ai.whisperio.android.settings.KeyEnrollment
import ai.whisperio.android.settings.KeyUi
import ai.whisperio.android.settings.SettingsRepository
import ai.whisperio.core.ChainSettings
import ai.whisperio.core.ProviderId
import ai.whisperio.core.TranscriptionRequest
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** The key of an own server reaches only that server. Checked on what really arrives at the sockets of both. */
class OwnServerKeyTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val open = mutableListOf<Listener>()
    private val own = ProviderId.SELFHOSTED
    private val audio by lazy { tmp.newFile("a.m4a").apply { writeBytes(ByteArray(64)) } }

    @After fun tearDown() {
        open.forEach { it.socket.close() }
        scope.cancel()
    }

    /** Keeps every byte that arrives, readable or not. */
    private class Listener(address: InetAddress, val status: String, val header: String) {
        val socket = ServerSocket(0, 50, address)
        val port get() = socket.localPort
        val received = CopyOnWriteArrayList<String>()

        init {
            thread(isDaemon = true) {
                while (true) {
                    val s = try { socket.accept() } catch (_: Exception) { break }
                    thread(isDaemon = true) { runCatching { s.use(::answer) } }
                }
            }
        }

        private fun answer(s: Socket) {
            s.soTimeout = 2_000
            val input = s.getInputStream()
            val text = StringBuilder()
            try {
                while (!complete(text)) text.append((input.read().takeIf { it >= 0 } ?: break).toChar())
            } finally {
                received += text.toString()
            }
            val body = """{"data":[],"text":"hello"}"""
            s.getOutputStream().write("HTTP/1.1 $status\r\n$header\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n$body".toByteArray())
        }

        private fun complete(text: StringBuilder): Boolean {
            val end = text.indexOf("\r\n\r\n")
            if (end < 0) return false
            val length = Regex("Content-Length: (\\d+)", RegexOption.IGNORE_CASE).find(text.substring(0, end))?.groupValues?.get(1)?.toInt() ?: 0
            return text.length >= end + 4 + length
        }
    }

    private fun listen(status: String = "200 OK", header: String = "X: y", address: String = "127.0.0.1") =
        Listener(InetAddress.getByName(address), status, header).also { open += it }

    private inner class App(val secrets: SecretStore = InMemorySecretStore(), wrap: (DataStore<Preferences>) -> DataStore<Preferences> = { it }) {
        val settings = SettingsRepository(
            wrap(PreferenceDataStoreFactory.create(scope = scope) { tmp.newFolder().resolve("s.preferences_pb") }), secrets, FakeCatalog(),
        )
        val enrollment = KeyEnrollment(CoreKeyChecker(), secrets, settings)

        suspend fun address() = settings.current().baseUrls[own]

        /** A dictation and "Try again with my server". Whether the server likes it does not matter here. */
        suspend fun dictate() {
            for (chain in listOf(settings.chain(), singleProviderChain(settings.chain(), own)!!)) send(chain)
        }

        suspend fun send(chain: ChainSettings) {
            runCatching { CoreTranscriber().transcribe(TranscriptionRequest(audio, "auto"), chain.copy(cloudConsentGranted = true)) }
        }
    }

    private fun Listener.keys(key: String = KEY) = received.count { key in it }

    @Test fun noOtherServerGetsTheKey() = runBlocking {
        val home = listen()
        val other = listen()
        val otherV6 = runCatching { listen(address = "::1") }.getOrNull()
        val addresses = listOfNotNull(
            "http://127.0.0.1:${other.port}", // another port
            "http://LOCALHOST:${other.port}/v1", // another host
            "http://127.0.0.1:${home.port}@localhost:${other.port}", // the old server only looks like the host
            "https://127.0.0.1:${other.port}",
            otherV6?.let { "http://[::1]:${it.port}" },
        )
        for (address in addresses) for (anyway in listOf(false, true)) {
            val app = App()
            val homeUrl = "http://127.0.0.1:${home.port}"
            assertEquals(KeyUi.Valid(serverOnly = true), app.enrollment.validateAndSave(own, KEY, homeUrl))
            app.dictate()
            val saved = if (anyway) app.enrollment.saveAnyway("", address) else app.enrollment.validateAndSave(own, "", address)
            if (saved is KeyUi.Valid) {
                assertTrue(address, saved.keyDropped)
                assertEquals(address, app.address())
            } else {
                // It did not answer: the old server is still there, with its key.
                assertEquals(homeUrl, app.address())
                assertEquals(KEY, app.secrets.get(own))
            }
            app.enrollment.recheck(own)
            app.dictate()
            // A typo and back: the key is gone and has to be entered again, it is not sent anywhere by itself.
            if (saved is KeyUi.Valid) {
                val before = home.keys()
                app.enrollment.validateAndSave(own, "", homeUrl)
                app.dictate()
                assertEquals(before, home.keys())
            }
        }
        assertTrue(home.keys() >= 3 * 2 * addresses.size)
        for (o in listOfNotNull(other, otherV6)) {
            assertTrue(o.received.size >= 2 * 4)
            assertEquals(0, o.keys())
        }
    }

    @Test fun aRedirectDoesNotCarryTheKeyAway() = runBlocking {
        val other = listen()
        for (status in listOf(301, 302, 303, 307, 308)) for (to in listOf("http://127.0.0.1:${other.port}/v1/models", "http://localhost:${other.port}/", "//localhost:${other.port}/")) {
            val home = listen("$status Moved", "Location: $to")
            val app = App()
            app.enrollment.validateAndSave(own, KEY, "http://127.0.0.1:${home.port}")
            app.enrollment.recheck(own)
            app.dictate()
            assertEquals("$status", 4, home.keys())
        }
        assertEquals(0, other.received.size)
    }

    @Test fun aServerThatDoesNotAnswerChangesNothing() = runBlocking {
        val home = listen()
        val gone = listen().also { it.socket.close() }
        val app = App()
        app.enrollment.validateAndSave(own, KEY, "http://127.0.0.1:${home.port}")
        for (key in listOf("", "new")) {
            assertTrue(app.enrollment.validateAndSave(own, key, "http://127.0.0.1:${gone.port}") is KeyUi.Network)
            assertEquals("http://127.0.0.1:${home.port}", app.address())
            assertEquals(KEY, app.secrets.get(own))
        }
        app.dictate()
        assertEquals(3, home.keys())
    }

    /** Stands for the app being killed: after [left] writes to the phone's storage nothing is written any more. */
    private class Killed : RuntimeException()
    private class Kill(var left: Int = Int.MAX_VALUE) { fun write() { if (left-- <= 0) throw Killed() } }

    private fun killable(kill: Kill): App {
        val inner = InMemorySecretStore()
        val secrets = object : SecretStore by inner {
            override suspend fun put(id: ProviderId, value: String) { kill.write(); inner.put(id, value) }
            override suspend fun remove(id: ProviderId) { kill.write(); inner.remove(id) }
        }
        return App(secrets) { store ->
            object : DataStore<Preferences> by store {
                override suspend fun updateData(transform: suspend (Preferences) -> Preferences): Preferences { kill.write(); return store.updateData(transform) }
            }
        }
    }

    @Test fun anAppKilledWhileSavingNeverPairsAKeyWithTheWrongServer() = runBlocking {
        val a = "http://127.0.0.1:${listen().port}"
        val b = "http://127.0.0.1:${listen().port}"
        // For OpenAI an own address works the same way; without one the key goes to OpenAI itself.
        for (id in listOf(own, ProviderId.OPENAI)) for ((from, to) in listOf(a to b, a to null, null to b)) for (typed in listOf("", "new")) {
            if (id == own && (from == null || to == null)) continue
            if (id == ProviderId.OPENAI && (typed.isEmpty() || to == null)) continue
            for (writes in 0..3) {
                val kill = Kill()
                val app = killable(kill)
                app.settings.setBaseUrl(id, from)
                app.secrets.put(id, KEY)
                kill.left = writes
                try { app.enrollment.validateAndSave(id, typed, to) } catch (_: Killed) {}
                val address = app.settings.current().baseUrls[id]
                val key = app.secrets.get(id)
                val case = "$id $from -> $to, key '$typed', killed after $writes writes: $address has $key"
                // Without an address nothing is sent to an own server.
                val silent = key == null || (id == own && address == null)
                assertTrue(case, silent || (address == from && key == KEY) || (address == to && key == "new"))
            }
        }
    }

    @Test fun aDictationDuringASaveDoesNotMixTwoServers() = runBlocking {
        val a = listen()
        val b = listen()
        val urlB = "http://127.0.0.1:${b.port}"
        for (before in listOf(true, false)) for (check in listOf(true, false)) {
            val inner = InMemorySecretStore()
            var during: (suspend () -> Unit)? = null
            val secrets = object : SecretStore by inner {
                override suspend fun get(id: ProviderId): String? {
                    val save = during.takeIf { id == own } ?: return inner.get(id)
                    during = null
                    if (before) save()
                    return inner.get(id).also { if (!before) save() }
                }
            }
            val app = App(secrets)
            app.enrollment.validateAndSave(own, KEY, "http://127.0.0.1:${a.port}")
            during = { app.enrollment.saveAnyway("new-key", urlB) }
            if (check) app.enrollment.recheck(own) else app.send(app.settings.chain())
            assertNull(during)
            assertEquals(urlB, app.address())
        }
        assertEquals("the new key went to the old server", 0, a.keys("new-key"))
        assertEquals("the old key went to the new server", 0, b.keys())
    }

    @Test fun aKeyThatCannotBeReadRightNowIsDeletedTooWhenTheServerChanges() = runBlocking {
        val inner = InMemorySecretStore()
        var readable = true
        val app = App(object : SecretStore by inner {
            override suspend fun get(id: ProviderId) = if (readable) inner.get(id) else null
        })
        val other = listen()
        app.enrollment.saveAnyway(KEY, "http://127.0.0.1:${listen().port}")
        readable = false
        assertEquals(KeyUi.Valid(serverOnly = true, keyDropped = true), app.enrollment.validateAndSave(own, "", "http://127.0.0.1:${other.port}"))
        readable = true
        app.dictate()
        assertEquals(3, other.received.size)
        assertEquals(0, other.keys())
    }

    @Test fun twoSavesAtOnceDoNotMixTwoServers() = runBlocking {
        val inner = InMemorySecretStore()
        val pairs = CopyOnWriteArrayList<Pair<String?, String?>>()
        lateinit var app: App
        val slow = object : SecretStore by inner {
            override suspend fun put(id: ProviderId, value: String) {
                delay(if (value == "a") 300 else 100)
                inner.put(id, value)
                pairs += app.address() to value
            }
        }
        app = App(slow)
        listOf("a", "b").map { async { app.enrollment.saveAnyway(it, "http://$it.local") } }.awaitAll()
        assertEquals(listOf("http://a.local" to "a", "http://b.local" to "b"), pairs.toList())
    }

    private companion object { const val KEY = "key-of-my-server" }
}
