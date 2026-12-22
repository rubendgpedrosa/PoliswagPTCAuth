package com.poliswag.passport

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginWindowTest {
    @Test fun defaultStaysTiny() {
        assertFalse(LoginWindow.useFullScreen(false, false))
    }

    @Test fun userOptionOrDebugFlagShowsFullScreen() {
        assertTrue(LoginWindow.useFullScreen(true, false))
        assertTrue(LoginWindow.useFullScreen(false, true))
        assertTrue(LoginWindow.useFullScreen(true, true))
    }
}
