package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VersionsTest {
    @Test
    fun newerComparesNumbersNotText() {
        assertEquals(true, Versions.newer("1.2.0", "1.1.1"))
        assertEquals(true, Versions.newer("1.10.0", "1.9.9"))
        assertEquals(true, Versions.newer("2.0", "1.9.9"))
        assertEquals(true, Versions.newer("v1.2.0", "1.1.1"))
        assertEquals(false, Versions.newer("1.1.1", "1.1.1"))
        assertEquals(false, Versions.newer("1.1.0", "1.1.1"))
        assertEquals(false, Versions.newer("1.2.0-beta", "1.2.0"))
    }

    @Test
    fun textThatIsNotAVersionIsNeverNewer() {
        assertEquals(false, Versions.newer("Poliswag Passport", "1.0.0"))
        assertEquals(false, Versions.newer("", "1.0.0"))
        assertEquals(false, Versions.newer(null, "1.0.0"))
        assertEquals(false, Versions.newer("1.2.0", null))
        assertEquals(false, Versions.newer("1.2.3.4", "1.0.0"))
        assertNull(Versions.parse("1.x"))
    }

    @Test
    fun infoMessageFromTheHelperIsRead() {
        val msg = Protocol.parseIncoming("""{"type":"info","helper_version":"1.2.0","latest_version":"1.3.0"}""")
        assertEquals(IncomingMessage.Info(helperVersion = "1.2.0", latestVersion = "1.3.0"), msg)
    }
}
