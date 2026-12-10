package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Test

class ParallelTest {
    private val routes = listOf("http://a:1", "http://b:1", "socks5://c:1")

    private fun pick(
        startIndex: Int = 0,
        now: Long = 100_000,
        list: List<String> = routes,
        coolUntil: Map<String, Long> = emptyMap()
    ) = Parallel.pick(list, startIndex, now, coolUntil)

    @Test
    fun slotsAreTheTotalCappedAndAtLeastOne() {
        // No proxies, or fewer than the total: Dragonite decides, the total caps it.
        assertEquals(10, Parallel.slots(requested = 10, sdkInt = 30))
        assertEquals(Parallel.MAX, Parallel.slots(requested = 9999, sdkInt = 34))
        assertEquals(1, Parallel.slots(requested = 0, sdkInt = 34))
        assertEquals(1, Parallel.slots(requested = -3, sdkInt = 34))
    }

    @Test
    fun oldAndroidRunsOneAtATime() {
        assertEquals(1, Parallel.slots(requested = 4, sdkInt = 27))
        assertEquals(4, Parallel.slots(requested = 4, sdkInt = 28))
    }

    @Test
    fun everySlotHasItsOwnProcessClasses() {
        val services = (1 until Parallel.MAX).map { SlotServices.forSlot(it) }
        val screens = (1 until Parallel.MAX).map { ChallengeScreens.forSlot(it) }
        assertEquals(Parallel.MAX - 1, services.toSet().size)
        assertEquals(Parallel.MAX - 1, screens.toSet().size)
        assertEquals(ChallengeActivity::class.java, ChallengeScreens.forSlot(0))
    }

    /** Unit tests run from the app module folder. Out of step: run android/tools/gen_slots.py. */
    @Test
    fun manifestNamesEverySlotProcessAndNoMore() {
        val manifest = java.io.File("src/main/AndroidManifest.xml").readText()
        for (slot in 1 until Parallel.MAX) {
            assertEquals(1, Regex("""name="\.SlotService$slot" [^>]*process=":slot$slot"""").findAll(manifest).count())
            assertEquals(1, Regex("""name="\.ChallengeActivity$slot" [^>]*process=":slot$slot"""").findAll(manifest).count())
        }
        assertEquals(2 * (Parallel.MAX - 1), Regex("""android:process=":slot\d+"""").findAll(manifest).count())
    }

    @Test
    fun pickTakesTurns() {
        assertEquals(0, pick(startIndex = 0))
        assertEquals(1, pick(startIndex = 1))
        assertEquals(0, pick(startIndex = 3))
        assertEquals(-1, pick(list = emptyList()))
        // No proxies: one route, every login goes through it.
        assertEquals(0, pick(list = listOf("direct"), startIndex = 7))
    }

    @Test
    fun memoryWarnsOnlyWhenSeveralLoginsNeedMoreThanIsFree() {
        assertEquals(false, Parallel.memory(slots = 2, freeMb = 2000).tooMuch)
        assertEquals(true, Parallel.memory(slots = 4, freeMb = 500).tooMuch)
        assertEquals(3, Parallel.memory(slots = 4, freeMb = 500).fits)
        // One at a time is how the app always ran: never a warning, whatever is free.
        assertEquals(false, Parallel.memory(slots = 1, freeMb = 0).tooMuch)
        // Even with nothing free, "room for" never says zero.
        assertEquals(1, Parallel.memory(slots = 8, freeMb = -50).fits)
    }

    @Test
    fun memoryUsesThePhonesOwnMeasurementsOnceItHasSome() {
        assertEquals(Parallel.DEFAULT_MB_PER_LOGIN, Parallel.mbPerLogin(emptyList()))
        // The largest recent login, plus the page's process the app cannot see.
        assertEquals(180 + Parallel.PAGE_PROCESS_MB, Parallel.mbPerLogin(listOf(150, 180, 160)))
        val measured = Parallel.memory(slots = 3, freeMb = 800, measuredProcessMb = listOf(130))
        assertEquals(600L, measured.neededMb)
        assertEquals(false, measured.tooMuch)
        assertEquals(4, measured.fits)
    }

    @Test
    fun memoryNoteGivesTheNumbers() {
        assertEquals(
            "One login takes about 150 MB (a guess until a login has run); 640 MB free now, room for about 4 at once.",
            Parallel.memory(slots = 1, freeMb = 640).describe()
        )
        assertEquals(
            "About 400 MB of memory for 2 logins at once (200 MB each, measured on this phone); " +
                "1.9 GB free now, room for about 10 at once.",
            Parallel.memory(slots = 2, freeMb = 2000, measuredProcessMb = listOf(130)).describe()
        )
        assertEquals(
            "About 14.6 GB of memory for 100 logins at once (150 MB each, a guess until a login has run); " +
                "640 MB free now, room for about 4 at once. That is more than the phone has: Android may " +
                "stop some logins, or other apps.",
            Parallel.memory(slots = 100, freeMb = 640).describe()
        )
    }

    @Test
    fun restingRouteIsSkippedUntilItsRestEnds() {
        val resting = mapOf("http://a:1" to 160_000L)
        assertEquals(1, pick(startIndex = 0, coolUntil = resting))
        // Its rest over, it takes its turn again.
        assertEquals(0, pick(startIndex = 0, coolUntil = resting, now = 160_000))
    }

    @Test
    fun allResting() {
        val resting = mapOf("http://a:1" to 400_000L, "http://b:1" to 130_000L, "socks5://c:1" to 900_000L)
        assertEquals(-1, pick(coolUntil = resting))
        assertEquals(true, Parallel.allResting(routes, resting, 100_000))
        assertEquals(false, Parallel.allResting(routes, resting, 130_000))
        assertEquals(false, Parallel.allResting(routes, mapOf("http://a:1" to 400_000L), 100_000))
        assertEquals(false, Parallel.allResting(emptyList(), resting, 100_000))
    }
}
