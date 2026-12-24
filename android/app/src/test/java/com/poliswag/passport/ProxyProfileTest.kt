package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProxyProfileTest {
    @Test
    fun parsesIpwhoShape() {
        val body = """{"ip":"203.0.113.10","success":true,"timezone":{"id":"Europe/Lisbon"}}"""
        assertEquals(
            ProxyProfile("Europe/Lisbon", "203.0.113.10"),
            ProxyProfileLookup.parseProxyProfile(body)
        )
    }

    @Test
    fun parsesIpinfoShapeAndIpv6() {
        val body = """{"ip":"2001:db8::1","timezone":"America/New_York"}"""
        assertEquals(
            ProxyProfile("America/New_York", "2001:db8::1"),
            ProxyProfileLookup.parseProxyProfile(body)
        )
    }

    @Test
    fun rejectsBadTimezoneOrIp() {
        assertNull(ProxyProfileLookup.parseProxyProfile("""{"ip":"203.0.113.10","timezone":"Mars/Olympus"}"""))
        assertNull(ProxyProfileLookup.parseProxyProfile("""{"ip":"not-an-ip","timezone":"UTC"}"""))
        assertNull(ProxyProfileLookup.parseProxyProfile("""{"ip":"203.0.113.10"}"""))
        assertNull(ProxyProfileLookup.parseProxyProfile("not json"))
    }

    @Test
    fun derivesLocaleFromCountryWhenKnown() {
        val body = """{"ip":"203.0.113.10","country_code":"US","timezone":{"id":"America/New_York"}}"""
        assertEquals(
            ProxyProfile("America/New_York", "203.0.113.10", "en-US"),
            ProxyProfileLookup.parseProxyProfile(body)
        )
        val pt = """{"ip":"198.51.100.7","country":"PT","timezone":"Europe/Lisbon"}"""
        assertEquals(
            ProxyProfile("Europe/Lisbon", "198.51.100.7", "pt-PT"),
            ProxyProfileLookup.parseProxyProfile(pt)
        )
    }
}
