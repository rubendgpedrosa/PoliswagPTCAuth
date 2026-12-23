package com.poliswag.passport

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {

    @Test
    fun parseIncoming_parsesJobMessage() {
        val raw = """{"type":"job","id":"job-123","username":"ash","password":"secret","url":"https://access.pokemon.com/login"}"""
        val msg = Protocol.parseIncoming(raw)
        assertTrue(msg is IncomingMessage.Job)
        val job = msg as IncomingMessage.Job
        assertEquals("job-123", job.id)
        assertEquals("ash", job.username)
        assertEquals("secret", job.password)
        assertEquals("https://access.pokemon.com/login", job.url)
        assertEquals(70_000L, job.timeoutMs)
    }

    @Test
    fun parseIncoming_readsJobTimeout() {
        val raw = """{"type":"job","id":"j","username":"u","password":"p","url":"https://access.pokemon.com/login","timeout_ms":45000}"""
        val job = Protocol.parseIncoming(raw) as IncomingMessage.Job
        assertEquals(45_000L, job.timeoutMs)
    }

    @Test
    fun parseIncoming_parsesCancelMessage() {
        val raw = """{"type":"cancel","id":"job-456","status":"TIMEOUT"}"""
        val msg = Protocol.parseIncoming(raw)
        assertTrue(msg is IncomingMessage.Cancel)
        val cancel = msg as IncomingMessage.Cancel
        assertEquals("job-456", cancel.id)
        assertEquals("TIMEOUT", cancel.status)
    }

    @Test
    fun parseIncoming_defaultsCancelStatusWhenMissing() {
        val raw = """{"type":"cancel","id":"job-789"}"""
        val msg = Protocol.parseIncoming(raw) as IncomingMessage.Cancel
        assertEquals("CANCELLED", msg.status)
    }

    @Test
    fun parseIncoming_parsesProxiesMessage() {
        assertEquals(
            IncomingMessage.Proxies("LOCAL\nhttp://a:1\n"),
            Protocol.parseIncoming("""{"type":"proxies","proxies":"LOCAL\nhttp://a:1\n"}""")
        )
        assertEquals(IncomingMessage.Proxies(""), Protocol.parseIncoming("""{"type":"proxies","proxies":""}"""))
    }

    @Test
    fun parseIncoming_returnsNullForInvalidOrUnknownMessages() {
        assertNull(Protocol.parseIncoming("not json"))
        assertNull(Protocol.parseIncoming("""{"type":"unknown","id":"1"}"""))
        assertNull(Protocol.parseIncoming("""{"type":"job"}"""))
        assertNull(Protocol.parseIncoming("""{"type":"proxies"}"""))
    }

    @Test
    fun serializeResult_includesLoginCodeOnlyWhenPresent() {
        val successJson = JSONObject(Protocol.serializeResult("id-1", Protocol.STATUS_SUCCESS, "code-xyz"))
        assertEquals("result", successJson.getString("type"))
        assertEquals("id-1", successJson.getString("id"))
        assertEquals("SUCCESS", successJson.getString("status"))
        assertEquals("code-xyz", successJson.getString("login_code"))

        val invalidJson = JSONObject(Protocol.serializeResult("id-2", Protocol.STATUS_INVALID))
        assertEquals("result", invalidJson.getString("type"))
        assertEquals("id-2", invalidJson.getString("id"))
        assertEquals("INVALID", invalidJson.getString("status"))
        assertFalse(invalidJson.has("login_code"))
    }

    @Test
    fun serializeResult_includesReasonCategoryRouteAndEngine() {
        val json = JSONObject(Protocol.serializeResult(
            "id", Protocol.STATUS_ERROR, reason = "blocked by Imperva", category = "blocked",
            routeFailed = true, engine = "android-webview 130", route = "http://192.0.2.1:8080"
        ))
        assertEquals("blocked by Imperva", json.getString("reason"))
        assertEquals("blocked", json.getString("category"))
        assertTrue(json.getBoolean("route_failed"))
        assertEquals("android-webview 130", json.getString("engine"))
        assertEquals("http://192.0.2.1:8080", json.getString("route"))
    }

    @Test
    fun outcomeCategory_namesCommonFailures() {
        assertEquals("success", Protocol.outcomeCategory("SUCCESS", null, false))
        assertEquals("local_timeout", Protocol.outcomeCategory("ERROR", "local 70s timeout", false))
        assertEquals("no_captcha", Protocol.outcomeCategory("ERROR", "bot-check page with no captcha", false))
        assertEquals("blocked", Protocol.outcomeCategory("ERROR", "blocked by Imperva", true))
        assertEquals("proxy", Protocol.outcomeCategory("ERROR", "proxy host refused the username/password", true))
        assertEquals("load_error", Protocol.outcomeCategory("ERROR", "page load error (-6)", true))
        assertEquals("route_failed", Protocol.outcomeCategory("ERROR", null, true))
    }

    @Test
    fun serializeChallenge_formatsExpectedJson() {
        val json = JSONObject(Protocol.serializeChallenge("job-999"))
        assertEquals("challenge", json.getString("type"))
        assertEquals("job-999", json.getString("id"))
    }

    @Test
    fun serializeCapabilities_identifiesAndroidWorker() {
        val json = JSONObject(Protocol.serializeCapabilities("android-webview 130.0", manualLogin = true))
        assertEquals("capabilities", json.getString("type"))
        assertEquals("android", json.getString("client"))
        assertEquals("android-webview 130.0", json.getString("engine"))
        assertTrue(json.getBoolean("trusted_input"))
        assertTrue(json.getBoolean("manual_login"))
    }

    @Test
    fun buildWebSocketUrl_appendsWorkerAndClient() {
        assertEquals(
            "wss://passport.example.com/ws?worker=android-abc123&client=android",
            Protocol.buildWebSocketUrl("wss://passport.example.com/ws", "android-abc123", "android")
        )
    }

    @Test
    fun buildWebSocketUrl_appendsWorkerWithoutToken() {
        val url = Protocol.buildWebSocketUrl("wss://passport.example.com/ws", "android-abc123")
        assertEquals("wss://passport.example.com/ws?worker=android-abc123", url)
    }

    @Test
    fun buildWebSocketUrl_appendsWithAmpersandWhenQueryExists() {
        val url = Protocol.buildWebSocketUrl("ws://192.168.1.5:5090/ws?foo=bar", "android-1")
        assertEquals("ws://192.168.1.5:5090/ws?foo=bar&worker=android-1", url)
    }

    @Test
    fun describeConnectFailure_pointsAtTheLikelyCause() {
        assertEquals(true, Protocol.describeConnectFailure(403, null).contains("Worker Token"))
        assertEquals(true, Protocol.describeConnectFailure(404, null).contains("Helper URL"))
        assertEquals(true, Protocol.describeConnectFailure(null, java.net.ConnectException("x")).contains("cannot reach"))
        assertEquals(true, Protocol.describeConnectFailure(null, java.net.UnknownHostException("h")).contains("not found"))
        // Unknown errors show only the error type, never a message that could hold a URL.
        assertEquals("IllegalStateException", Protocol.describeConnectFailure(null, IllegalStateException("ws://h/ws?token=secret")))
    }

    @Test
    fun blockReason_namesWhoRefused() {
        val edge = mapOf("X-Iinfo" to "5-123-0 PNNN RT(1 2) q(0 -1 -1 -1) r(0 -1) B15(4,200,0) U18", "Content-Type" to "text/html")
        assertTrue(Protocol.blockReason(403, edge).startsWith("blocked by Imperva"))
        val origin = mapOf("x-iinfo" to "5-123-0 0NNN RT(1 2) q(0 0 0 -1) r(1 1) U5", "content-type" to "text/html; charset=utf-8")
        assertEquals(Protocol.PTC_REFUSED, Protocol.blockReason(403, origin))
        assertEquals("HTTP 403 on the login", Protocol.blockReason(403, emptyMap()))
        assertEquals("HTTP 429 on the login", Protocol.blockReason(429, edge))
    }
}
