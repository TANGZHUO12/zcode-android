package com.tangzhuo.zcode.ui.composer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 提及的书面形式：构造与解析（对照上游 `mentions/mentionMarkdown.ts`、`promptMentionLabel.ts`）。 */
class MentionsTest {
    private val file = MentionItem("file:/w/src/app.ts", MentionCategory.Files, "app.ts", "src/app.ts", "src/app.ts", "[app.ts](./src/app.ts)")
    private val goal = MentionItem("slash:goal", MentionCategory.Commands, "goal", "", "goal", "/goal")

    @Test
    fun `files become links with the name as the label`() {
        assertEquals("[app.ts](./src/app.ts)", MentionMarkdown.file("src/app.ts", "app.ts"))
        assertEquals("[app.ts](/home/me/app.ts)", MentionMarkdown.file("/home/me/app.ts", "app.ts"))
        assertEquals("[app.ts](./app.ts)", MentionMarkdown.file("./app.ts", "app.ts"))
        assertEquals("[app.ts](../app.ts)", MentionMarkdown.file("../app.ts", "app.ts"))
        assertEquals("[config](#anchors)", MentionMarkdown.file("#anchors", "config"))
        // 目录以斜杠收尾，这样气泡里能还原出「文件夹」。
        assertEquals("[src](./src/)", MentionMarkdown.file("src/", "src", "directory"))
        assertEquals("[src](./src/)", MentionMarkdown.file("src\\\\", "src", "directory"))
        // 附加目录的文件用绝对路径做链接目标。
        assertEquals("[a.ts](/other/a.ts)", MentionMarkdown.file("/other/a.ts", "a.ts"))
    }

    @Test
    fun `brackets and angle brackets in labels and destinations are escaped`() {
        assertEquals("[\\[x\\].ts](./a.ts)", MentionMarkdown.file("a.ts", "[x].ts"))
        assertEquals("[a>b.txt](./a\\>b.txt)", MentionMarkdown.file("a>b.txt", "a>b.txt"))
    }

    @Test
    fun `skills sessions subagents and plugins`() {
        assertEquals("\$code-review", MentionMarkdown.skill("code-review", null))
        assertEquals("[\$x](/home/.zcode/skills/x/SKILL.md)", MentionMarkdown.skill("x", "/home/.zcode/skills/x/SKILL.md"))
        assertEquals("@Explore", MentionMarkdown.subagent("Explore"))
        assertEquals("#sess_1", MentionMarkdown.session("sess_1", null))
        assertEquals("#sess_1", MentionMarkdown.session("sess_1", "sess_1"))
        assertEquals("[#登录失败](#sess_1)", MentionMarkdown.session("sess_1", " 登录失败 "))
        assertEquals("[@Browser](plugin://browser@zcode)", MentionMarkdown.plugin("Browser", "browser@zcode"))
        assertEquals("[@按钮](zcode-element://ref-1)", MentionMarkdown.element("按钮", "ref-1"))
    }

    @Test
    fun `what a mention shows in the editor`() {
        assertEquals("app.ts", file.displayText)
        // 命令的标签不带斜杠（上游只是用样式把它首字母大写显示）。
        assertEquals("goal", goal.displayText)
        assertEquals("src", MentionItem("f:dir", MentionCategory.Files, "@src", "", "src", "", data = MentionData(kind = "directory")).displayText)
        assertEquals("登录", MentionMarkdown.displayLabel(MentionCategory.Sessions, "#登录", "sess_1"))
        assertEquals("x", MentionMarkdown.displayLabel(MentionCategory.Skills, "\$x", "x"))
        assertEquals("Browser", MentionMarkdown.displayLabel(MentionCategory.Plugins, "[@Browser](plugin://a@b)", "a@b"))
        // 旧草稿可能把整条链接写进了标签：显示时只取人能读的部分。
        assertEquals("x", MentionMarkdown.displayLabel(MentionCategory.Skills, "[\$x](/p/SKILL.md)", "x"))
        assertEquals("fallback", MentionMarkdown.displayLabel(MentionCategory.Sessions, "   ", "fallback"))
    }

    @Test
    fun `links collapse back to readable text`() {
        assertEquals("看 Name 这个", MentionMarkdown.plainText("看 [@Name](plugin://a@b) 这个"))
        assertEquals("看 app.ts 这个", MentionMarkdown.plainText("看 [app.ts](./a.ts) 这个"))
        assertEquals("Code Review", MentionMarkdown.skillDisplayLabel("code-review"))
        assertEquals("My Skill", MentionMarkdown.skillDisplayLabel("my_skill"))
        assertEquals("New Skill", MentionMarkdown.skillDisplayLabel("New Skill"))
    }

    @Test
    fun `parse turns the message into chips and text`() {
        fun text(value: String) = MentionPart.Text(value)

        assertEquals(
            listOf(text("看 "), MentionPart.File("app.ts", "./src/app.ts"), text(" 这个")),
            MentionMarkdown.parse("看 [app.ts](./src/app.ts) 这个"),
        )
        assertEquals(listOf(MentionPart.Directory("src")), MentionMarkdown.parse("[src](./src/)"))
        assertEquals(listOf(MentionPart.Skill("Code Review")), MentionMarkdown.parse("[\$Code Review](/p/SKILL.md)"))
        assertEquals(listOf(MentionPart.Plugin("Browser", "browser@zcode")), MentionMarkdown.parse("[@Browser](plugin://browser@zcode)"))
        // 插件标识不合法时只当展示，不猜它的身份。
        assertEquals(listOf(MentionPart.Plugin("Browser", null)), MentionMarkdown.parse("[@Browser](plugin://bad id)"))
        assertEquals(listOf(MentionPart.Session("登录")), MentionMarkdown.parse("[#登录](#sess_abc)"))
        assertEquals(listOf(MentionPart.Session("sess_abc")), MentionMarkdown.parse("[#sess_abc](#sess_abc)"))
        assertEquals(listOf(MentionPart.Element("x")), MentionMarkdown.parse("[@x](zcode-element://ref-1)"))
        // 链接目标可以带尖括号；文件路径里的转义只还原 Markdown 标点。
        assertEquals(listOf(MentionPart.File("a", "a(b)")), MentionMarkdown.parse("[a](<a\\(b\\)>)"))
    }

    @Test
    fun `bare tokens are recognised too`() {
        assertEquals(
            listOf(
                MentionPart.Text("用 "), MentionPart.Skill("skill"), MentionPart.Text(" 和 "),
                MentionPart.Command("goal"), MentionPart.Text(" 以及 "),
                MentionPart.Subagent("Explore"), MentionPart.Text(" 再加 "),
                MentionPart.Session("sess_1"), MentionPart.Text(" 好了"),
            ),
            MentionMarkdown.parse("用 \$skill 和 /goal 以及 @Explore 再加 #sess_1 好了"),
        )
        assertEquals(listOf(MentionPart.Skill("x")), MentionMarkdown.parse("\$x"))
        // 邮箱、路径片段、句中的标点都不算提及。
        assertEquals(listOf(MentionPart.Text("联系 foo@bar.com")), MentionMarkdown.parse("联系 foo@bar.com"))
        assertEquals(listOf(MentionPart.Text("a/b")), MentionMarkdown.parse("a/b"))
        assertEquals(listOf(MentionPart.Text("#task_1")), MentionMarkdown.parse("#task_1"))
    }
}
