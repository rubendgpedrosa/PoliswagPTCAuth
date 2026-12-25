package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Test

class SlotMessagesTest {
    private val job = IncomingMessage.Job("id", "user", "pass", "https://access.pokemon.com/", 45_000L)

    @Test fun aSlotProcessGetsTheWholeProxy() {
        // Every field differs from its default, so a field that is not sent fails here.
        val proxy = ProxyEntry("https", "host", 8080, "u", "p", true, "Europe/Lisbon", "pt-PT")
        val data = SlotMessages.startBundle(job, proxy, reuseCookies = true, manualLogin = false)
        assertEquals(proxy, SlotMessages.proxyFrom(data))
        assertEquals(job, SlotMessages.jobFrom(data))
    }

    @Test fun noProxyStaysNoProxy() {
        assertEquals(null, SlotMessages.proxyFrom(SlotMessages.startBundle(job, null, false, false)))
    }
}
