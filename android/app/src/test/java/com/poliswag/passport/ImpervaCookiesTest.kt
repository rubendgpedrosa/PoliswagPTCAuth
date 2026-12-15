package com.poliswag.passport

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ImpervaCookiesTest {
    private val header = "visid_incap_1=a; _csrf=x; incap_ses_2_1=b; ory_kratos_session=s; reese84=r"

    @After fun reset() = ImpervaCookies.clear()

    @Test
    fun pick_keepsOnlyImpervaCookies() {
        assertEquals(listOf("visid_incap_1=a", "incap_ses_2_1=b", "reese84=r"), ImpervaCookies.pick(header))
    }

    @Test
    fun goodLoginKeeps_failureDrops() {
        ImpervaCookies.record("r", success = true, cookieHeader = header, now = 0)
        assertEquals(3, ImpervaCookies.take("r", now = 1).size)
        ImpervaCookies.record("r", success = false, cookieHeader = header, now = 2)
        assertTrue(ImpervaCookies.take("r", now = 3).isEmpty())
    }

    @Test
    fun expiresByAgeAndUses() {
        ImpervaCookies.record("r", success = true, cookieHeader = header, now = 0)
        assertTrue(ImpervaCookies.take("r", now = ImpervaCookies.MAX_AGE_MS + 1).isEmpty())
        ImpervaCookies.record("r", success = true, cookieHeader = header, now = 0)
        repeat(ImpervaCookies.MAX_USES) {
            assertEquals(3, ImpervaCookies.take("r", now = 1).size)
            ImpervaCookies.record("r", success = true, cookieHeader = header, now = 1)
        }
        assertTrue(ImpervaCookies.take("r", now = 1).isEmpty())
    }

    @Test
    fun routesAreSeparate() {
        ImpervaCookies.record("a", success = true, cookieHeader = header, now = 0)
        assertTrue(ImpervaCookies.take("b", now = 1).isEmpty())
    }

    @Test
    fun setCookieHeader_setsHttpOnlySecureAttributes() {
        assertEquals(
            "reese84=r; Path=/; Secure; HttpOnly; SameSite=Lax",
            ImpervaCookies.setCookieHeader("reese84=r")
        )
    }
}
