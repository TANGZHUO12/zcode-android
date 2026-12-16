package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 缺内容检查（手写文案这一套：Texts 和两个区域词条文件）。上游那套 Zh.kt 的同类检查在 tools/test-strings.mjs 里。
 *
 * 每组文案三个 object：中文表、英文表、入口。这里对着源文件和运行时各查一遍，缺一条就红：
 * 1. 三处的名字一一对应、顺序一致（照着源文件数）；
 * 2. 入口里每条引用的正是中文表、英文表里的同名常量；
 * 3. 运行时：中文语言下入口取到的是中文表的值，英文语言下取到的是英文表的值；
 * 4. 英文表里没有空着的条目（还没翻的），也没有把中文原样抄过去的；
 * 5. 带占位符的两边占位符同名、个数一样。
 */
class UiStringsCompletenessTest {

    /**
     * 一组文案：入口的 object，和它所在的源文件。中文表叫 `<名字>Table`；英文表 Texts 那组叫 `TextsEnTable`（和 Zh.kt 的
     * EnTable 对称），两个区域词条文件叫 `<名字>En`。
     */
    private class Group(val name: String, val enTable: String, val entry: Any, val file: String)

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private val groups = listOf(
        Group("Texts", "TextsEnTable", Texts, "ui/Texts.kt"),
        Group("StringsSettings", "StringsSettingsEn", StringsSettings, "ui/StringsSettings.kt"),
        Group("StringsChat", "StringsChatEn", StringsChat, "ui/StringsChat.kt"),
    )

    @Test
    fun `the Chinese table, the English table and the entry carry the same names in the same order`() {
        for (group in groups) {
            val source = Source(group)
            val zh = source.zh.keys.toList()
            val en = source.en.keys.toList()
            val entry = source.entryNames()
            assertTrue("${group.name} 的中文表是空的", zh.isNotEmpty())
            assertEquals("${group.name}：中文表和英文表的名字、顺序不一致", zh, en)
            assertEquals("${group.name}：中文表和入口的名字、顺序不一致", zh, entry)
        }
    }

    @Test
    fun `every entry reads the constant of the same name from both tables`() {
        val wiring = Regex("""val ([A-Z0-9_]+) get\(\) = uiText\(([A-Za-z]+)\.([A-Z0-9_]+), ([A-Za-z]+)\.([A-Z0-9_]+)\)""")
        for (group in groups) {
            for (line in Source(group).entryBody.lines()) {
                val match = wiring.matchEntire(line.trim()) ?: continue
                val (name, zhObject, zhName, enObject, enName) = match.destructured
                assertEquals("${group.name}：$name 引用的不是中文表", "${group.name}Table.$name", "$zhObject.$zhName")
                assertEquals("${group.name}：$name 引用的不是英文表", "${group.enTable}.$name", "$enObject.$enName")
            }
        }
    }

    @Test
    fun `under Chinese the entry yields the Chinese table and under English the English table`() {
        for (group in groups) {
            val source = Source(group)
            val type = group.entry::class.java
            for ((name, zhValue) in source.zh) {
                val getter = type.getDeclaredMethod("get$name").apply { isAccessible = true }
                AppLanguage.current = AppLanguage.ZH_CN
                assertEquals("${group.name}.$name 在中文语言下不是中文表的值", zhValue, getter.invoke(group.entry))
                AppLanguage.current = AppLanguage.EN_US
                assertEquals("${group.name}.$name 在英文语言下不是英文表的值", source.en.getValue(name), getter.invoke(group.entry))
            }
        }
    }

    @Test
    fun `no entry in the English tables is blank`() {
        for (group in groups) {
            val source = Source(group)
            val blank = source.en.filterValues { it.isBlank() }.keys
            assertTrue("${group.name} 的英文表里还没翻：$blank", blank.isEmpty())
        }
    }

    @Test
    fun `no entry in the English tables is a copy of its Chinese original`() {
        val cjk = Regex("[\u3400-\u9fff]")
        for (group in groups) {
            val source = Source(group)
            val copied = source.zh.filter { (name, value) -> cjk.containsMatchIn(value) && source.en[name] == value }.keys
            assertTrue("${group.name} 的英文表里照抄了中文：$copied", copied.isEmpty())
        }
    }

    @Test
    fun `placeholders are named the same and appear as often in both languages`() {
        val placeholder = Regex("""\{[A-Za-z]+\}""")
        for (group in groups) {
            val source = Source(group)
            for ((name, value) in source.zh) {
                val expected = placeholder.findAll(value).map { it.value }.sorted().toList()
                assertEquals("${group.name}.$name 的占位符两边不一样", expected, placeholder.findAll(source.en.getValue(name)).map { it.value }.sorted().toList())
            }
        }
    }

    /**
     * 一个源文件里三段的正文：中文表叫 `<名字>Table`、英文表的名字由 [Group.enTable] 给、入口叫 `<名字>`，正文到顶格的右花括号为止。
     * 表里的值是把字符串字面量拼起来的（折行用 + 接的那条也拼成一条），行尾注释不算。
     */
    private class Source(group: Group) {
        private val file: String = read(group.file)
        val zh: Map<String, String> = table(body(group, "${group.name}Table"))
        val en: Map<String, String> = table(body(group, group.enTable))
        val entryBody: String = body(group, group.name)

        fun entryNames(): List<String> = Regex("""^    val ([A-Z0-9_]+) get\(\)""", RegexOption.MULTILINE).findAll(entryBody).map { it.groupValues[1] }.toList()

        private fun body(group: Group, objectName: String): String {
            val start = file.indexOf("\nobject $objectName {\n")
            assertTrue("${group.file} 里找不到 object $objectName", start >= 0)
            val end = file.indexOf("\n}\n", start + 1)
            assertTrue("${group.file} 的 object $objectName 没有收尾", end > start)
            return file.substring(start + 1, end + 1)
        }

        private fun table(body: String): Map<String, String> {
            val result = LinkedHashMap<String, String>()
            val head = Regex("""^    const val ([A-Z0-9_]+) =(.*)$""", RegexOption.MULTILINE)
            val lines = body.lines()
            var index = 0
            while (index < lines.size) {
                val match = head.matchEntire(lines[index])
                if (match == null) {
                    index += 1
                    continue
                }
                val value = StringBuilder()
                var scanned = scan(match.groupValues[2])
                value.append(scanned.first)
                // 这一行字面量后面还接着 +：说明折行了，下一行还是这一条的。
                while (scanned.second.trimEnd().endsWith("+")) {
                    index += 1
                    scanned = scan(lines[index])
                    value.append(scanned.first)
                }
                result[match.groupValues[1]] = value.toString()
                index += 1
            }
            return result
        }

        /** 一行代码：字符串字面量拼起来的一段，和字面量后面到行尾注释为止的代码。 */
        private fun scan(line: String): Pair<String, String> {
            val literals = StringBuilder()
            val code = StringBuilder()
            var i = 0
            while (i < line.length) {
                val c = line[i]
                if (c == '"') {
                    i += 1
                    while (line[i] != '"') {
                        if (line[i] == '\\') {
                            i += 1
                            literals.append(when (line[i]) {
                                'n' -> '\n'
                                't' -> '\t'
                                else -> line[i]
                            })
                        } else {
                            literals.append(line[i])
                        }
                        i += 1
                    }
                    i += 1
                } else if (c == '/' && i + 1 < line.length && line[i + 1] == '/') {
                    break
                } else {
                    code.append(c)
                    i += 1
                }
            }
            return literals.toString() to code.toString()
        }

        companion object {
            /** 测试的工作目录是 android/app；从别处跑时再往上一级找一次。 */
            private fun read(file: String): String =
                listOf(File("src/main/java/com/tangzhuo/zcode/$file"), File("app/src/main/java/com/tangzhuo/zcode/$file")).firstOrNull { it.isFile }?.readText()
                    ?: error("找不到源文件 $file（工作目录是 ${File(".").absolutePath}）")
        }
    }
}
