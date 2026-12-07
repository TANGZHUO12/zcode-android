package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** 引擎的堆上限：设备内存的 15%，最少 512MB（用户 2026-12-07 定）。 */
class EngineEnvTest {
    private fun mb(n: Long) = n * 1024L * 1024L

    @Test
    fun `the heap limit is fifteen percent of the device memory`() {
        // 小米 Redmi Note 17（标 8GB，系统报 7683100 kB）
        assertEquals(1125, EngineEnv.heapMbFor(7683100L * 1024))
        assertEquals(1800, EngineEnv.heapMbFor(mb(12000)))
        assertEquals(900, EngineEnv.heapMbFor(mb(6000)))
        assertEquals(600, EngineEnv.heapMbFor(mb(4000)))
    }

    @Test
    fun `tiny devices never go below the floor`() {
        assertEquals(512, EngineEnv.heapMbFor(mb(1024)))
        assertEquals(512, EngineEnv.heapMbFor(0))
    }

    @Test
    fun `node gets the computed heap limit in its options`() {
        val options = EngineEnv.nodeArgv(File("/engine"), jitless = false, proxyApplied = false, heapMb = 1125)
        assertTrue(options.toString(), "--max-old-space-size=1125" in options)
        assertTrue(options.toString(), "--jitless" !in options && "--use-env-proxy" !in options)
        val jitless = EngineEnv.nodeArgv(File("/engine"), jitless = true, proxyApplied = true, heapMb = 600)
        assertTrue(jitless.toString(), "--max-old-space-size=600" in jitless && "--jitless" in jitless && "--use-env-proxy" in jitless)
        // 入口脚本和预载脚本排在最后
        assertEquals(File("/engine/android-env.cjs").path, jitless[jitless.lastIndex - 1])
        assertEquals(File("/engine/main.mjs").path, jitless.last())
    }
}
