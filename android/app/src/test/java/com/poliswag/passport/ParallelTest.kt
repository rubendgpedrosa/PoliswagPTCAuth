package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Test

class ParallelTest {
    private val a = ProxyEntry("http", "a.example", 8080)
    private val b = ProxyEntry("http", "b.example", 8080)
    private val c = ProxyEntry("socks5", "c.example", 1080)

    @Test
    fun slotsNeverExceedProxies() {
        assertEquals(1, Parallel.slots(requested = 4, proxyCount = 0, sdkInt = 30))
        assertEquals(1, Parallel.slots(requested = 4, proxyCount = 1, sdkInt = 30))
        assertEquals(2, Parallel.slots(requested = 4, proxyCount = 2, sdkInt = 30))
        assertEquals(3, Parallel.slots(requested = 3, proxyCount = 9, sdkInt = 30))
    }

    @Test
    fun slotsAreCappedAndAtLeastOne() {
        assertEquals(Parallel.MAX, Parallel.slots(requested = 99, proxyCount = 99, sdkInt = 34))
        assertEquals(1, Parallel.slots(requested = 0, proxyCount = 5, sdkInt = 34))
        assertEquals(1, Parallel.slots(requested = -3, proxyCount = 5, sdkInt = 34))
    }

    @Test
    fun oldAndroidRunsOneAtATime() {
        assertEquals(1, Parallel.slots(requested = 4, proxyCount = 9, sdkInt = 27))
        assertEquals(4, Parallel.slots(requested = 4, proxyCount = 9, sdkInt = 28))
    }

    @Test
    fun pickProxyTakesTurns() {
        val list = listOf(a, b, c)
        assertEquals(0, Parallel.pickProxy(list, 0, emptySet()))
        assertEquals(1, Parallel.pickProxy(list, 1, emptySet()))
        assertEquals(0, Parallel.pickProxy(list, 3, emptySet()))
    }

    @Test
    fun pickProxySkipsRoutesInUse() {
        val list = listOf(a, b, c)
        assertEquals(1, Parallel.pickProxy(list, 0, setOf(a.rule)))
        assertEquals(0, Parallel.pickProxy(list, 2, setOf(c.rule)))
        assertEquals(2, Parallel.pickProxy(list, 0, setOf(a.rule, b.rule)))
    }

    @Test
    fun pickProxyGivesNothingWhenAllBusyOrEmpty() {
        assertEquals(-1, Parallel.pickProxy(listOf(a, b), 0, setOf(a.rule, b.rule)))
        assertEquals(-1, Parallel.pickProxy(emptyList(), 0, emptySet()))
        // The same proxy listed twice is one route.
        assertEquals(-1, Parallel.pickProxy(listOf(a, a), 1, setOf(a.rule)))
    }
}
