package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CliStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * 已装工具卡片上「装于」的日期（用户 2026-12-16 报的：凌晨装的 JDK 显示成前一天）。
 * 装的时刻是引擎按 UTC 写的，日期要按设备所在的时区算；以前直接截前 10 位，截出来的是 UTC 的日期。
 */
class CliInstalledDateTest {
    private val shanghai: ZoneId = ZoneId.of("Asia/Shanghai")
    private val utc: ZoneId = ZoneOffset.UTC

    // 全局语言是进程级状态，每个用例走完都恢复默认中文。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `the installed date is the local one`() {
        // 东八区的 12-16 凌晨 03:25。
        assertEquals("2026年12月16日", cliInstalledDate("2026-12-15T19:25:51.300Z", zone = shanghai))
        // 同一个时刻，在 UTC 那里还是 12-15。
        assertEquals("2026年12月15日", cliInstalledDate("2026-12-15T19:25:51.300Z", zone = utc))
        assertEquals("2026年12月15日", cliInstalledDate("2026-12-15T19:25:51Z", zone = utc))
        // 不带毫秒、前后带空格的也认。
        assertEquals("2026年12月16日", cliInstalledDate(" 2026-12-15T19:25:51Z ", zone = shanghai))
    }

    @Test
    fun `an explicit offset is accepted and still converted to the local date`() {
        // 带 +08:00 偏移的写法（就是东八区 12-16 凌晨 03:25）：换到 UTC 是 12-15，换到东八区是 12-16。
        assertEquals("2026年12月15日", cliInstalledDate("2026-12-16T03:25:51+08:00", zone = utc))
        assertEquals("2026年12月16日", cliInstalledDate("2026-12-16T03:25:51+08:00", zone = shanghai))
    }

    @Test
    fun `what is not an instant with a zone yields nothing`() {
        for (bad in listOf(null, "", "   ", "yesterday", "2026-12-16", "2026-12-16T03:25:51")) {
            assertNull("「$bad」不该解析出日期", cliInstalledDate(bad, zone = shanghai))
        }
    }

    @Test
    fun `the date follows the interface language`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Dec 16, 2026", cliInstalledDate("2026-12-15T19:25:51.300Z", zone = shanghai))
        assertEquals("Dec 15, 2026", cliInstalledDate("2026-12-15T19:25:51.300Z", zone = utc))
    }

    @Test
    fun `the meta line shows the local date or no date at all`() {
        val tool = CliStore.Tool("libtv", "libtv", "1.2.0", true, null, emptyList(), false, 0L, 1024L, "2026-12-15T19:25:51.300Z")
        // 这一行按设备时区取日期；期望值用同一个函数按同一个时区算，这台机器在哪个时区都对得上。
        assertEquals("共 1.00 KB · 装于 ${cliInstalledDate(tool.installedAt)}", cliInstalledMetaLine(tool))
        // 解析不了就不写这一段，不退回截前 10 位。
        assertEquals("共 1.00 KB", cliInstalledMetaLine(tool.copy(installedAt = "yesterday")))
        assertEquals("共 1.00 KB", cliInstalledMetaLine(tool.copy(installedAt = null)))
        AppLanguage.current = AppLanguage.EN_US
        val line = cliInstalledMetaLine(tool)
        assertEquals("1.00 KB in total · Installed ${cliInstalledDate(tool.installedAt, language = AppLanguage.EN_US)}", line)
        assertFalse(line, line.contains("装于"))
    }
}
