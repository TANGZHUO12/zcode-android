package com.tangzhuo.zcode.ui.panel

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path as ComposePath
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.conversation.AttachmentScope
import com.tangzhuo.zcode.ui.conversation.ComposerAttachment
import com.tangzhuo.zcode.ui.composer.AttachmentMetadata
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.UUID

/** 一笔。坐标是画板的逻辑坐标（1280×800）。 */
class WhiteboardStroke(val color: Color, val width: Float, val points: List<Offset>)

/** 一块画板。照上游 lib/whiteboard.ts 的 WhiteboardDocument。 */
class WhiteboardDocument(val id: String, name: String) {
    var name by mutableStateOf(name)
    val strokes = mutableStateListOf<WhiteboardStroke>()
    val undone = mutableStateListOf<WhiteboardStroke>()

    fun add(stroke: WhiteboardStroke) {
        strokes += stroke
        undone.clear()
    }

    fun undo() {
        if (strokes.isEmpty()) return
        undone += strokes.removeAt(strokes.size - 1)
    }

    fun redo() {
        if (undone.isEmpty()) return
        strokes += undone.removeAt(undone.size - 1)
    }

    fun clear() {
        strokes.clear()
        undone.clear()
    }
}

/** 每个工作区自己的画板（上游 whiteboardStore，按工作区隔离）。 */
class WhiteboardStore {
    private val boards = SnapshotStateMap<String, WhiteboardDocument>()

    /** 取这个工作区的画板；没有就建一块。 */
    fun board(workspacePath: String): WhiteboardDocument = boards.getOrPut(workspacePath) {
        WhiteboardDocument("whiteboard:${UUID.randomUUID()}", Zh.WHITEBOARD_DEFAULT_NAME)
    }

    fun all(): List<WhiteboardDocument> = boards.values.toList()
}

private val SWATCHES = listOf(Color(0xFF111827), Color(0xFF2563EB), Color(0xFF16A34A), Color(0xFFDC2626), Color(0xFFCA8A04), Color(0xFF7C3AED))
private const val CANVAS_WIDTH = 1280f
private const val CANVAS_HEIGHT = 800f
private val BACKGROUND = Color.White

/** 弹窗占屏幕的比例（宽、高各占这么多）。 */
private const val DIALOG_FRACTION = 0.7f

/**
 * 画板弹窗（用户 2026-12-04 定）：应用内的弹窗，居中盖住屏幕约 70% 的区域，左侧栏也在它下面；
 * 点弹窗外面或者按返回键关掉。上面一条是画板名字和「关闭」，下面依次是颜色和笔触粗细、画布、
 * 撤销 / 重做 / 清空和「添加到对话区」。没有橡皮：画错了撤销或者清空。
 *
 * 「添加到对话区」把画板导出成 PNG，作为附件放进当前的输入框，然后关掉弹窗。
 */
@Composable
fun WhiteboardDialog(model: AppModel) {
    val session by model.store.session.collectAsStateWithLifecycle()
    val workspacePath = session?.workspacePath ?: model.store.newTaskTarget.value.workspacePath
    val board = remember(workspacePath) { model.whiteboards.board(workspacePath) }
    var color by remember { mutableStateOf(SWATCHES.first()) }
    var strokeWidth by remember { mutableStateOf(6f) }
    var nameDraft by remember(board.id) { mutableStateOf(board.name) }
    // 正在画的这一笔，画完才进画板。
    var draft by remember { mutableStateOf<WhiteboardStroke?>(null) }
    val scope = rememberCoroutineScope()
    val colors = ZCodeTheme.colors
    val outline = MaterialTheme.colorScheme.outline

    fun addToChat() {
        scope.launch {
            val png = exportPng(board)
            val attachments: AttachmentScope = model.composers.scope(model.activeComposerKey()).attachments
            val ok = withContext(Dispatchers.Main) { attachments.add(ComposerAttachment(exportName(board.name), "image/png", png.size, png)) }
            if (!ok) {
                model.store.notify(Notice.Message(Zh.CHAT_ATTACHMENTS_MAX_FILES.replace("{count}", AttachmentMetadata.MAX_ATTACHMENTS.toString())))
            } else {
                model.closeWhiteboard()
            }
        }
    }

    Dialog(onDismissRequest = model::closeWhiteboard, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val shape = rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))
        Column(
            Modifier
                .fillMaxHeight(DIALOG_FRACTION)
                .fillMaxWidth(DIALOG_FRACTION)
                .clip(shape)
                .background(colors.card)
                .border(1.dp, outline, shape),
        ) {
            Row(
                Modifier.fillMaxWidth().height(40.dp).padding(start = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                ZTextField(
                    value = nameDraft,
                    onValueChange = {
                        nameDraft = it
                        if (it.isNotBlank()) board.name = it
                    },
                    modifier = Modifier.weight(1f),
                )
                ZIconButton(ZIcons.X, onClick = model::closeWhiteboard)
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                SWATCHES.forEach { swatch -> Swatch(swatch, color == swatch) { color = swatch } }
                Slider(
                    value = strokeWidth,
                    onValueChange = { strokeWidth = it },
                    valueRange = 2f..18f,
                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                )
            }
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(12.dp), contentAlignment = Alignment.Center) {
                // 画布保持 16:10，在剩下的区域里缩到放得下。
                val canvasWidth = minOf(maxWidth, maxHeight * (CANVAS_WIDTH / CANVAS_HEIGHT))
                val canvasHeight = canvasWidth * (CANVAS_HEIGHT / CANVAS_WIDTH)
                val canvasShape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
                Canvas(
                    Modifier
                        .size(canvasWidth, canvasHeight)
                        .clip(canvasShape)
                        .background(BACKGROUND)
                        .border(1.dp, outline, canvasShape)
                        .pointerInput(board, color, strokeWidth) {
                            // 把手指的位置换算成画板的逻辑坐标（1280×800）。
                            fun toCanvas(offset: Offset) = Offset(offset.x / size.width * CANVAS_WIDTH, offset.y / size.height * CANVAS_HEIGHT).let {
                                Offset(it.x.coerceIn(0f, CANVAS_WIDTH), it.y.coerceIn(0f, CANVAS_HEIGHT))
                            }
                            detectDragGestures(
                                onDragStart = { position -> draft = WhiteboardStroke(color, strokeWidth, listOf(toCanvas(position))) },
                                onDrag = { change, _ ->
                                    draft = draft?.let { WhiteboardStroke(it.color, it.width, it.points + toCanvas(change.position)) }
                                },
                                onDragEnd = {
                                    draft?.let(board::add)
                                    draft = null
                                },
                                onDragCancel = {
                                    draft?.let(board::add)
                                    draft = null
                                },
                            )
                        },
                ) {
                    // 笔画存的是逻辑坐标，画的时候缩放到画布的实际大小。
                    withTransform({ scale(size.width / CANVAS_WIDTH, size.height / CANVAS_HEIGHT, pivot = Offset.Zero) }) {
                        for (stroke in board.strokes + listOfNotNull(draft)) drawStroke(stroke)
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                ZIconButton(ZIcons.Undo2, onClick = board::undo, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, enabled = board.strokes.isNotEmpty())
                ZIconButton(ZIcons.Redo2, onClick = board::redo, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, enabled = board.undone.isNotEmpty())
                ZIconButton(ZIcons.Trash2, onClick = board::clear, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, enabled = board.strokes.isNotEmpty())
                Spacer(Modifier.weight(1f))
                ZButton(Zh.WHITEBOARD_ADD_TO_CHAT, primary = true, enabled = board.strokes.isNotEmpty(), onClick = ::addToChat)
            }
        }
    }
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawStroke(stroke: WhiteboardStroke) {
    val first = stroke.points.firstOrNull() ?: return
    if (stroke.points.size == 1) {
        drawCircle(stroke.color, radius = stroke.width / 2, center = first)
        return
    }
    val path = ComposePath().apply {
        moveTo(first.x, first.y)
        for (point in stroke.points.drop(1)) lineTo(point.x, point.y)
    }
    drawPath(path, stroke.color, style = Stroke(width = stroke.width, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

@Composable
private fun Swatch(color: Color, selected: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .padding(horizontal = 2.dp)
            .size(24.dp)
            .clip(CircleShape)
            .background(color)
            .border(if (selected) 2.dp else 1.dp, if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.outline, CircleShape)
            .pointerInput(Unit) { detectTapGestures { onClick() } },
    )
}

private fun exportName(name: String): String =
    (name.trim().replace(Regex("[<>:\"/\\\\|?*]+"), "-").replace(Regex("^\\.+|\\.+$"), "").ifEmpty { "whiteboard" }) + ".png"

/** 把画板画成 1280×800 的 PNG。 */
private suspend fun exportPng(board: WhiteboardDocument): ByteArray = withContext(Dispatchers.Default) {
    val bitmap = Bitmap.createBitmap(CANVAS_WIDTH.toInt(), CANVAS_HEIGHT.toInt(), Bitmap.Config.ARGB_8888)
    val canvas = android.graphics.Canvas(bitmap)
    canvas.drawColor(BACKGROUND.toArgb())
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    for (stroke in board.strokes) {
        paint.color = stroke.color.toArgb()
        paint.strokeWidth = stroke.width
        val first = stroke.points.firstOrNull() ?: continue
        if (stroke.points.size == 1) {
            paint.style = Paint.Style.FILL
            canvas.drawCircle(first.x, first.y, stroke.width / 2, paint)
            paint.style = Paint.Style.STROKE
            continue
        }
        val path = Path().apply {
            moveTo(first.x, first.y)
            for (point in stroke.points.drop(1)) lineTo(point.x, point.y)
        }
        canvas.drawPath(path, paint)
    }
    ByteArrayOutputStream().use { out ->
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        bitmap.recycle()
        out.toByteArray()
    }
}
