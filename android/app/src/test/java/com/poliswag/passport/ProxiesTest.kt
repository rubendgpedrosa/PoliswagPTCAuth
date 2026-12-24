package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProxiesTest {
    @Test
    fun parsesCommonForms() {
        assertEquals(ProxyEntry("http", "1.2.3.4", 8080), Proxies.parseLine("1.2.3.4:8080"))
        assertEquals(ProxyEntry("http", "p.example.com", 3128, "user", "pa:ss"), Proxies.parseLine("p.example.com:3128:user:pa:ss"))
        assertEquals(ProxyEntry("http", "host", 80, "user", "p@ss:word"), Proxies.parseLine("http://user:p@ss:word@host:80/"))
        assertEquals(ProxyEntry("https", "host", 443), Proxies.parseLine("HTTPS://host:443"))
        assertEquals(ProxyEntry("socks5", "10.0.0.1", 1080), Proxies.parseLine("socks5://10.0.0.1:1080"))
        assertEquals(ProxyEntry("http", "::1", 8080, "u", "p"), Proxies.parseLine("u:p@[::1]:8080"))
    }

    @Test
    fun rotatingInFrontMarksTheProxy() {
        assertEquals(
            ProxyEntry("http", "gate.example.com", 7000, "user", "pass", rotating = true),
            Proxies.parseLine("ROTATING gate.example.com:7000:user:pass")
        )
        assertTrue(Proxies.parseLine("rotating  socks5://h:1080").rotating)
        assertEquals("http h:1 (rotating)", Proxies.parseLine("Rotating user:secret@h:1").label)
        assertFalse(Proxies.parseLine("rotating.example.com:80").rotating)
    }

    @Test
    fun ruleAndLabelNeverContainCredentials() {
        val p = Proxies.parseLine("http://user:secret@host:8080")
        assertEquals("http://host:8080", p.rule)
        assertFalse(p.label.contains("secret") || p.label.contains("user"))
        assertTrue(p.hasCredentials)
        assertEquals("http://[::1]:8080", Proxies.parseLine("[::1]:8080").rule)
    }

    @Test
    fun parseListSkipsBlanksAndReportsLineNumbersOnly() {
        val r = Proxies.parseList("\n# comment\n1.2.3.4:8080\nuser:secret@nope\nftp://h:1\nsocks5://u:secret@h:1080\nh:99999\n")
        assertEquals(listOf(ProxyEntry("http", "1.2.3.4", 8080)), r.proxies)
        assertEquals(4, r.errors.size)
        assertTrue(r.errors[0].startsWith("line 4:"))
        assertFalse(r.errors.any { it.contains("secret") })
    }

    @Test
    fun emptyTextMeansNoProxy() {
        val r = Proxies.parseList("  \n")
        assertTrue(r.proxies.isEmpty() && r.errors.isEmpty())
        assertEquals(listOf<ProxyEntry?>(null), r.routes)
    }

    @Test
    fun aListWithNoValidProxyHasNoRouteUnlessItIsBlank() {
        val commentsOnly = Proxies.parseList("# first\n# second\n")
        assertTrue(commentsOnly.proxies.isEmpty())
        assertTrue(commentsOnly.routes.isEmpty())

        val invalidOnly = Proxies.parseList("ftp://h:1\nh:99999\n")
        assertEquals(2, invalidOnly.errors.size)
        assertTrue(invalidOnly.routes.isEmpty())

        // Blank text still means the own connection, and LOCAL brings it back.
        assertEquals(listOf<ProxyEntry?>(null), Proxies.parseList("").routes)
        assertEquals(listOf<ProxyEntry?>(null), Proxies.parseList("LOCAL\n# note\nbad line\n").routes)
    }

    @Test
    fun localLineAddsTheOwnConnectionInFront() {
        val a = ProxyEntry("http", "a", 1)
        assertEquals(listOf(null, a), Proxies.parseList("http://a:1\nlocal\n").routes)
        // Without LOCAL, only the proxies.
        assertEquals(listOf<ProxyEntry?>(a), Proxies.parseList("a:1").routes)
        // LOCAL alone is the same as no proxies.
        assertEquals(listOf<ProxyEntry?>(null), Proxies.parseList("LOCAL").routes)
    }

    @Test
    fun routeOfNamesTheRouteWithoutCredentials() {
        assertEquals(Proxies.DIRECT, Proxies.routeOf(null))
        val p = Proxies.parseLine("http://user:secret@host:8080")
        assertEquals("http://host:8080", Proxies.routeOf(p))
        assertFalse(Proxies.routeOf(p).contains("secret"))
    }

    @Test
    fun keepsTheFirstUserOfAnAddressAndReportsTheOthers() {
        val r = Proxies.parseList("a:one@h:1\nb:two@H:1\nh:1\na:one@h:1\nb:two@h:2\n")
        assertEquals(listOf("http://h:1 a", "http://h:1 a", "http://h:2 b"), r.proxies.map { "${it.rule} ${it.username}" })
        assertEquals(listOf("line 2", "line 3"), r.errors.map { it.substringBefore(":") })
        assertFalse(r.errors.any { it.contains("one") || it.contains("two") })
    }

    @Test
    fun routeKeyTellsProxiesWithDifferentCredentialsApart() {
        val a = Proxies.parseLine("user-a:pass-a@host:8080")
        val b = Proxies.parseLine("user-b:pass-a@host:8080")
        val c = Proxies.parseLine("user-a:pass-b@host:8080")
        assertEquals(Proxies.DIRECT, Proxies.routeKey(null))
        assertEquals(Proxies.routeKey(a), Proxies.routeKey(Proxies.parseLine("http://user-a:pass-a@host:8080/")))
        assertFalse(Proxies.routeKey(a) == Proxies.routeKey(b))
        assertFalse(Proxies.routeKey(a) == Proxies.routeKey(c))
        assertFalse(Proxies.routeKey(a) == Proxies.routeKey(null))
        // A credential that holds the separator must not make two exits look alike.
        val withPipe = Proxies.parseLine("user-a|b:pass-a@host:8080")
        val splitOther = Proxies.parseLine("user-a:b|pass-a@host:8080")
        assertFalse(Proxies.routeKey(withPipe) == Proxies.routeKey(splitOther))
        // The safe name stays one per host:port, without credentials.
        assertEquals(Proxies.routeOf(a), Proxies.routeOf(b))
        assertFalse(Proxies.routeOf(a).contains("user-a") || Proxies.routeOf(a).contains("pass-a"))
    }

    @Test
    fun parsesOptionalTimezoneAndLocaleAnnotations() {
        val p = Proxies.parseLine("user:pass@host:8080 TZ=Europe/London LANG=en-GB")
        assertEquals(ProxyEntry("http", "host", 8080, "user", "pass", false, "Europe/London", "en-GB"), p)
        val rotating = Proxies.parseLine("ROTATING host:7000 TZ=UTC LANG=pt-BR")
        assertTrue(rotating.rotating)
        assertEquals("UTC", rotating.timezone)
        assertEquals("pt-BR", rotating.locale)
        // Invalid annotations are rejected without echoing credentials.
        val bad = Proxies.parseList("user:secret@host:8080 LANG=en_US")
        assertEquals(1, bad.errors.size)
        assertFalse(bad.errors.any { it.contains("secret") })
    }

    @Test
    fun stateKeyChangesWithExplicitHints() {
        val a = Proxies.parseLine("user:pass@host:8080 TZ=Europe/London LANG=en-GB")
        val b = Proxies.parseLine("user:pass@host:8080 TZ=Europe/Lisbon LANG=en-GB")
        val c = Proxies.parseLine("user:pass@host:8080 TZ=Europe/London LANG=en-GB")
        assertEquals(Proxies.stateKey(a), Proxies.stateKey(c))
        assertFalse(Proxies.stateKey(a) == Proxies.stateKey(b))
        assertEquals(Proxies.DIRECT, Proxies.stateKey(null))
    }

    @Test
    fun sessionPlaceholderResolvesDeterministicallyPerWorkerAndRoute() {
        val template = Proxies.parseLine("user-session-{session}:pass@host:8080 TZ=UTC")
        assertTrue(Proxies.usesSessionTemplate(template))
        assertFalse(Proxies.usesSessionTemplate(Proxies.parseLine("user:pass@host:8080")))
        val route = Proxies.routeOf(template)
        val resolved = Proxies.resolveSession(template, "worker-a", route)
        assertTrue(Regex("user-session-[0-9a-f]{10}").matches(resolved.username))
        assertEquals(resolved, Proxies.resolveSession(template, "worker-a", route))
        assertFalse(resolved.username == Proxies.resolveSession(template, "worker-b", route).username)
        assertFalse(resolved.username == Proxies.resolveSession(template, "worker-a", "http://host:8081").username)
        assertEquals("http://host:8080", resolved.rule)
        assertFalse(resolved.label.contains("user-session"))
        // Password placeholders are supported too.
        val inPassword = Proxies.parseLine("user:pass-{session}@host:8080")
        val resolvedPassword = Proxies.resolveSession(inPassword, "worker-a", route)
        assertTrue(Regex("pass-[0-9a-f]{10}").matches(resolvedPassword.password))
        assertEquals("user", resolvedPassword.username)
    }
}
