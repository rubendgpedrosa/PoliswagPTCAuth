package com.poliswag.passport

/** Chooses whether a login WebView's background overlay fills the screen. */
object LoginWindow {
    /**
     * Full screen when the user opted in, or in a debug build with the
     * `poliswag_visible_login` global setting. Otherwise the overlay stays 1x1 and
     * only clips a full-size WebView.
     */
    fun useFullScreen(fullScreenOption: Boolean, debugVisible: Boolean): Boolean =
        fullScreenOption || debugVisible
}
