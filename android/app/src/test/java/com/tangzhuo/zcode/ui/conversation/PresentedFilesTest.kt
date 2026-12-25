package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PresentedFilesTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private var id = 0L

    private fun header(state: String, startedAt: Long = 1_000L): ConversationRow = ConversationRow(
        jsonObj("rowId" to ++id, "kind" to "turnHeader", "state" to state, "executionKind" to "agent", "startedAt" to startedAt),
    )

    private fun assistant(state: String): ConversationRow = ConversationRow(
        jsonObj("rowId" to ++id, "kind" to "assistantText", "state" to state, "text" to "完成"),
    )

    private fun call(
        status: String = "success",
        toolName: String = PRESENT_FILE_TOOL,
        output: String? = jsonObj("ok" to true, "paths" to listOf("/ws/report.pdf")).toString(),
    ): ConversationRow = ConversationRow(
        jsonObj(
            "rowId" to ++id,
            "kind" to "toolCall",
            "toolName" to toolName,
            "status" to status,
            "input" to jsonObj("paths" to listOf("report.pdf")),
            "output" to output?.let { jsonObj("text" to it) },
        ),
    )

    @Test
    fun `only a successful tool result with a successful payload is presented`() {
        val rows = listOf(
            header("completedSuccess"),
            call(output = jsonObj("ok" to true, "paths" to listOf("/ws/a.pdf", "/ws/a.pdf", "/ws/b.txt")).toString()),
            call(status = "running", output = jsonObj("ok" to true, "paths" to listOf("/ws/running.pdf")).toString()),
            call(status = "inputStreaming"),
            call(status = "pendingApproval"),
            call(status = "error"),
            call(status = "cancelled"),
        )
        assertEquals(listOf("/ws/a.pdf", "/ws/b.txt"), presentedPathsForTurn(rows))
    }

    @Test
    fun `an MCP business error is rejected even when the v4 row says success`() {
        val badPayloads = listOf(
            "MCP tool returned an error:\n不能交付这些文件：找不到文件",
            "not json",
            "[]",
            jsonObj("ok" to false, "paths" to listOf("/ws/no.pdf")).toString(),
            jsonObj("paths" to listOf("/ws/no.pdf")).toString(),
            jsonObj("ok" to true, "paths" to listOf("relative.pdf", "")).toString(),
        )
        for (payload in badPayloads) {
            assertEquals(payload, emptyList<String>(), presentedPathsForTurn(listOf(header("completedSuccess"), call(output = payload))))
        }
        assertEquals(emptyList<String>(), presentedPathsForTurn(listOf(header("completedSuccess"), call(output = null))))
    }

    @Test
    fun `the exact documents tool name is required`() {
        for (name in listOf("present_file", "mcp__other__present_file", "mcp__zcode_documents__read_document")) {
            assertEquals(name, emptyList<String>(), presentedPathsForTurn(listOf(header("completedSuccess"), call(toolName = name))))
        }
        assertEquals(listOf("/ws/report.pdf"), presentedPathsForTurn(listOf(header("completedSuccess"), call())))
    }

    @Test
    fun `streaming interrupted failed and control-only turns never present files`() {
        for (state in listOf("running", "completedInterrupted", "error")) {
            assertEquals(state, emptyList<String>(), presentedPathsForTurn(listOf(header(state), call())))
        }
        val control = ConversationRow(jsonObj("rowId" to ++id, "kind" to "turnHeader", "state" to "completedSuccess", "executionKind" to "controlOnly"))
        assertEquals(emptyList<String>(), presentedPathsForTurn(listOf(control, call())))
        // 老数据没有轮头时才回退到最后一段助手正文；没有正文就不猜。
        assertEquals(listOf("/ws/report.pdf"), presentedPathsForTurn(listOf(assistant("complete"), call())))
        assertEquals(emptyList<String>(), presentedPathsForTurn(listOf(assistant("interrupted"), call())))
        assertEquals(emptyList<String>(), presentedPathsForTurn(listOf(call())))
    }

    @Test
    fun `turn start comes from the real header rather than a late assistant row`() {
        val rows = listOf(header("completedSuccess", startedAt = 123_456L), assistant("complete"))
        assertEquals(123_456L, artifactTurnStartedAt(rows))
        assertNull(artifactTurnStartedAt(listOf(assistant("complete"))))
    }

    @Test
    fun `a successful header never turns an interrupted assistant tail into a legacy artifact`() {
        for (state in listOf("interrupted", "failed", "streaming")) {
            val rows = listOf(header("completedSuccess"), assistant(state))
            assertEquals(state, false, legacyArtifactsFinished(rows))
            // 显式交付是否出现由工具行和轮头独立决定；旧正文仍严格按自己的状态关闭。
            assertEquals(listOf("/ws/report.pdf"), presentedPathsForTurn(rows + call()))
        }
        assertEquals(true, legacyArtifactsFinished(listOf(header("completedSuccess"), assistant("complete"))))
    }

    @Test
    fun `explicit delivery accepts an old file while legacy guessing excludes old and out-of-scope files`() {
        val root = temporary.root
        val workspace = File(root, "workspace").apply { mkdir() }
        val downloads = File(root, "Download").apply { mkdir() }
        val outside = File(root, "private.pdf").apply { writeText("private") }
        val encodedOutside = File(root, "outside.pdf").apply { writeText("outside") }
        val encodedTraversal = ArtifactReferences.extract("[x](%2E%2E%2Foutside.pdf)", workspace.path).map { ArtifactCandidate(it.path, false) }
        assertTrue(encodedTraversal.isNotEmpty())
        val old = File(workspace, "old.pdf").apply { writeText("old"); setLastModified(1_000L) }
        val current = File(workspace, "current.pdf").apply { writeText("new"); setLastModified(20_000L) }
        val downloaded = File(downloads, "download.pdf").apply { writeText("download"); setLastModified(20_000L) }
        val unsupported = File(workspace, "program.so").apply { writeText("binary") }
        val escape = File(workspace, "escape.pdf")
        java.nio.file.Files.createSymbolicLink(escape.toPath(), outside.toPath())
        val candidates = encodedTraversal + listOf(
            ArtifactCandidate(old.path, explicit = true),
            ArtifactCandidate(old.path, explicit = false),
            ArtifactCandidate(current.path, explicit = false),
            ArtifactCandidate(outside.path, explicit = true),
            ArtifactCandidate(outside.path, explicit = false),
            ArtifactCandidate(downloaded.path, explicit = false),
            ArtifactCandidate(escape.path, explicit = false),
            ArtifactCandidate(unsupported.path, explicit = true),
        )
        val files = resolveArtifactFiles(candidates, workspace.path, listOf(workspace.path, downloads.path), turnStartedAt = 10_000L)
        assertEquals(listOf(old.canonicalPath, current.canonicalPath, downloaded.canonicalPath), files.map { it.path })
        // 没有可靠轮头的历史数据不做 mtime 猜测；canonical 与格式边界仍然有效。
        assertTrue(resolveArtifactFiles(listOf(ArtifactCandidate(old.path, false)), workspace.path, listOf(workspace.path), null).isNotEmpty())
    }

    @Test
    fun `invalid entries do not consume the six-file budget and canonical duplicates collapse`() {
        val workspace = File(temporary.root, "ws").apply { mkdir() }
        val valid = (1..8).map { index -> File(workspace, "$index.pdf").apply { writeText("$index") } }
        val text = (1..6).joinToString(" ") { "`missing-$it.pdf`" } + " " + valid.joinToString(" ") { "`${it.name}`" }
        // 公共旧接口仍截 6 个；真实卡片链路走 extractForDisplay，磁盘过滤后才取 6 个。
        assertEquals(6, ArtifactReferences.extract(text, workspace.path).size)
        val candidates = ArtifactReferences.extractForDisplay(text, workspace.path).map { ArtifactCandidate(it.path, false) }
        val files = resolveArtifactFiles(candidates, workspace.path, listOf(workspace.path), null)
        assertEquals(valid.take(6).map { it.canonicalPath }, files.map { it.path })
        val duplicate = resolveArtifactFiles(
            listOf(ArtifactCandidate(valid[0].path, true), ArtifactCandidate(valid[0].path, false)),
            workspace.path,
            listOf(workspace.path),
            null,
        )
        assertEquals(1, duplicate.size)
    }

    @Test
    fun `historical turns keep old files while new turns filter by start time`() {
        val workspace = File(temporary.root, "ws").apply { mkdir() }
        val old = File(workspace, "old.pdf").apply { writeText("old"); setLastModified(1_000L) }
        val candidate = listOf(ArtifactCandidate(old.path, explicit = false))
        assertTrue(resolveArtifactFiles(candidate, workspace.path, listOf(workspace.path), turnStartedAt = 5_000, filterSince = 10_000).isNotEmpty())
        assertTrue(resolveArtifactFiles(candidate, workspace.path, listOf(workspace.path), turnStartedAt = 15_000, filterSince = 10_000).isEmpty())
    }

    @Test
    fun `artifact filter baseline is written once and fails open for historical cards`() {
        val first = resolveArtifactMtimeFilterBaseline(stored = 0, packageUpdateTime = 9_000)
        assertEquals(9_000, first.value)
        assertEquals(true, first.persist)
        val laterUpgrade = resolveArtifactMtimeFilterBaseline(stored = first.value, packageUpdateTime = 20_000)
        assertEquals(9_000, laterUpgrade.value)
        assertEquals(false, laterUpgrade.persist)
        for (packageUpdateTime in listOf(null, 0L, -1L)) {
            val unavailable = resolveArtifactMtimeFilterBaseline(stored = 0, packageUpdateTime = packageUpdateTime)
            assertEquals(Long.MAX_VALUE, unavailable.value)
            assertEquals(false, unavailable.persist)
        }
        val existingSafeFallback = resolveArtifactMtimeFilterBaseline(stored = Long.MAX_VALUE, packageUpdateTime = 20_000)
        assertEquals(Long.MAX_VALUE, existingSafeFallback.value)
        assertEquals(false, existingSafeFallback.persist)
    }
}
