package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SigningCheckTest {
    @Test
    fun normalizeHexFormatsBytes() {
        assertEquals("00ff10", SigningCheck.normalizeHex(byteArrayOf(0x00, 0xff.toByte(), 0x10)))
    }

    @Test
    fun emptyExpectedDigestDisablesCheck() {
        assertTrue(SigningCheck.check(context = null, expected = ""))
    }
}
