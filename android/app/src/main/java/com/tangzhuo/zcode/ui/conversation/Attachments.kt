package com.tangzhuo.zcode.ui.conversation

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.AttachmentUploader
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.composer.AttachmentMetadata
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.UUID
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec

/** 附件的上传状态（上游 ComposerAttachmentUploadItem.uploadStatus）。 */
enum class UploadStatus {
    /** 会话还没准备好，暂时没法上传。 */
    WaitingSession,
    Queued,
    Uploading,
    Committing,
    Ready,
    Failed,
}

/** 输入框里的一个附件。添加时就把内容读进来；上传完成后带着引用。 */
class ComposerAttachment(val fileName: String, val mime: String, val sizeBytes: Int, val bytes: ByteArray) {
    val id: String = UUID.randomUUID().toString()
    var status: UploadStatus by mutableStateOf(UploadStatus.WaitingSession)
        internal set
    var progress: Int by mutableIntStateOf(0)
        internal set
    var error: String? by mutableStateOf(null)
        internal set

    /** 已经自动重试过几次（暂时性的错误只自动重试一次）。 */
    internal var autoRetries = 0

    /** 上传完成后服务端给的引用，随消息发出。 */
    var ref: JsonObject by mutableStateOf(jsonObj())
        internal set

    val isImage: Boolean get() = mime.substringBefore(';').startsWith("image/")
}

/**
 * 一个输入框的全部附件，以及它们的上传。照上游 useComposerAttachments 的状态机：
 * 附件加上来时如果有会话就排队上传（同时最多两个）；没有会话就等着，会话好了再传；
 * 暂时性的错误自动重试一次；发送时只认已经传完的。
 */
class AttachmentScope(private val scope: CoroutineScope) {
    val items = mutableStateListOf<ComposerAttachment>()

    private var workspacePath: String? = null
    private var sessionId: String? = null
    private var uploader: AttachmentUploader? = null
    private val gate = Semaphore(UPLOAD_CONCURRENCY)
    private val jobs = HashMap<String, Job>()

    /** 还没上传完的附件。发送按钮在它非空时不可用。 */
    val unready: List<ComposerAttachment> get() = items.filter { it.status != UploadStatus.Ready }

    /** 已上传附件的引用，顺序和添加时一致。 */
    fun readyRefs(): List<JsonObject> = items.filter { it.status == UploadStatus.Ready }.map { it.ref }

    /**
     * 输入框对应哪个会话。会话建好了或者换了会话之后调用，等着的附件会开始上传。
     * 换了会话（比如在新建任务页上换了一个项目）：上传是挂在会话上的，之前传完的附件要对着新会话重新传一遍。
     */
    fun attach(workspacePath: String?, sessionId: String?, uploader: AttachmentUploader?) {
        val changed = this.workspacePath != workspacePath || this.sessionId != sessionId
        this.workspacePath = workspacePath
        this.sessionId = sessionId
        this.uploader = uploader
        if (changed) items.filter { it.status == UploadStatus.Ready }.forEach { it.status = UploadStatus.WaitingSession }
        items.filter { it.status == UploadStatus.WaitingSession }.forEach(::enqueue)
    }

    /** 加一个附件。已经到上限时返回 false。 */
    fun add(attachment: ComposerAttachment): Boolean {
        if (items.size >= AttachmentMetadata.MAX_ATTACHMENTS) return false
        items += attachment
        enqueue(attachment)
        return true
    }

    fun remove(attachment: ComposerAttachment) {
        jobs.remove(attachment.id)?.cancel()
        items.remove(attachment)
    }

    fun retry(attachment: ComposerAttachment) {
        attachment.autoRetries = 0
        enqueue(attachment)
    }

    /** 消息发出去之后，把这次带上的附件清掉。 */
    fun clear() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        items.clear()
    }

    private fun enqueue(attachment: ComposerAttachment) {
        val workspace = workspacePath ?: return
        val session = sessionId ?: return
        val current = uploader ?: return
        if (attachment.status == UploadStatus.Ready || jobs[attachment.id]?.isActive == true) return
        attachment.status = UploadStatus.Queued
        attachment.error = null
        jobs[attachment.id] = scope.launch { upload(attachment, workspace, session, current) }
    }

    private suspend fun upload(attachment: ComposerAttachment, workspace: String, session: String, uploader: AttachmentUploader) {
        gate.withPermit {
            try {
                attachment.ref = jsonObj(
                    "ref" to uploader.put(workspace, session, attachment.fileName, attachment.mime, attachment.bytes) { phase, uploaded, total ->
                        attachment.status = if (phase == AttachmentUploader.Phase.Committing) UploadStatus.Committing else UploadStatus.Uploading
                        attachment.progress = progressPercent(uploaded, total)
                    },
                    "fileName" to attachment.fileName,
                    "mime" to attachment.mime,
                    "bytes" to attachment.sizeBytes,
                )
                attachment.status = UploadStatus.Ready
                attachment.progress = 100
                attachment.error = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "attachment upload failed", error)
                val message = error.message ?: "unknown"
                attachment.error = message
                // 暂时性的错误自动重试一次；再失败（或者一开始就是重试也没用的错误）就停下来等用户点重试。
                if (isTransient(error, message) && attachment.autoRetries < 1) {
                    attachment.autoRetries++
                    attachment.status = UploadStatus.Queued
                    attachment.progress = 0
                    delay(AUTO_RETRY_DELAY)
                    jobs[attachment.id] = scope.launch { upload(attachment, workspace, session, uploader) }
                } else {
                    attachment.status = UploadStatus.Failed
                }
            }
        }
    }

    companion object {
        private const val TAG = "AttachmentScope"
        private const val UPLOAD_CONCURRENCY = 2
        private const val AUTO_RETRY_DELAY = 500L

        /** 进度最多报到 99%，提交完成才到 100%。 */
        fun progressPercent(uploaded: Int, total: Int): Int = if (total <= 0) 0 else ((uploaded.toDouble() / total) * 99).toInt().coerceIn(0, 99)

        private val permanentFailures =
            Regex("""payloadTooLarge|invalidBase64|invalidServerProgress|frameTooLarge|permission|EACCES|ENOENT|not found|unsupported""", RegexOption.IGNORE_CASE)

        /**
         * 是不是暂时性的错误。上游的做法是排除掉一批明确「重试也没用」的原因（超限、格式不对、权限、找不到），
         * 其余都算暂时性。
         */
        fun isTransient(error: Throwable, message: String): Boolean =
            error !is AttachmentUploader.TooLargeException && error !is AttachmentUploader.UploadException && !permanentFailures.containsMatchIn(message)
    }
}

/** 从系统文件选择器选中的地址读出一个附件。读不了或太大时返回失败原因。 */
suspend fun readAttachment(context: Context, uri: Uri): Result<ComposerAttachment> = withContext(Dispatchers.IO) {
    runCatching {
        val resolver = context.contentResolver
        var name: String? = null
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) name = cursor.getString(0)
        }
        val fileName = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "attachment"
        val mime = AttachmentMetadata.resolveMime(resolver.getType(uri), fileName)
        val buffer = ByteArrayOutputStream()
        resolver.openInputStream(uri)?.use { input ->
            val chunk = ByteArray(64 * 1024)
            var total = 0
            while (true) {
                val read = input.read(chunk)
                if (read == -1) break
                total += read
                if (total > AttachmentUploader.MAX_BYTES) throw AttachmentUploader.TooLargeException(total)
                buffer.write(chunk, 0, read)
            }
        // 这句会经「读取附件失败：{message}」原样给用户看，所以是界面文案。
        } ?: throw IllegalStateException(StringsChat.ATTACHMENT_OPEN_FAILED)
        ComposerAttachment(fileName, mime, buffer.size(), buffer.toByteArray())
    }
}

/** 输入框里的附件条：图片显示缩略图，其它文件显示名字；上传中和失败时带上状态。 */
@Composable
fun AttachmentRow(attachments: List<ComposerAttachment>, onRemove: (ComposerAttachment) -> Unit, onRetry: (ComposerAttachment) -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (attachment in attachments) {
            if (attachment.isImage) ImageAttachmentCard(attachment, onRemove, onRetry) else FileAttachmentChip(attachment, onRemove, onRetry)
        }
    }
}

/** 96×96 的缩略图；上传中在中间显示进度，失败显示重试；右上角常驻移除按钮。 */
@Composable
private fun ImageAttachmentCard(attachment: ComposerAttachment, onRemove: (ComposerAttachment) -> Unit, onRetry: (ComposerAttachment) -> Unit) {
    val thumbnail by produceState<Bitmap?>(initialValue = null, attachment.id) { value = decodeThumbnail(attachment.bytes) }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Box(Modifier.size(96.dp).clip(shape).background(colors.tag).border(1.dp, material.outline, shape)) {
        val bitmap = thumbnail
        if (bitmap != null) {
            Image(bitmap.asImageBitmap(), contentDescription = attachment.fileName, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        } else {
            Icon(ZIcons.Image, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.align(Alignment.Center).size(24.dp))
        }
        when (attachment.status) {
            UploadStatus.Failed -> Box(
                Modifier.align(Alignment.Center).size(28.dp).clip(rememberArtStyleShape(8.dp, CircleShape)).background(colors.destructiveSurface).zClickable { onRetry(attachment) },
                contentAlignment = Alignment.Center,
            ) {
                Icon(ZIcons.RotateCw, contentDescription = Texts.UPLOAD_RETRY, tint = colors.destructiveSurfaceForeground, modifier = Modifier.size(14.dp))
            }

            UploadStatus.Uploading, UploadStatus.Committing -> LocalArtStyleSpec.current.determinateProgress(
                Modifier.align(Alignment.Center).size(28.dp).background(colors.toast, rememberArtStyleShape(8.dp, CircleShape)).padding(3.dp),
                (attachment.progress / 100f).coerceIn(0f, 1f),
                material.onSurface,
                28.dp,
                2.dp,
            )

            else -> Unit
        }
        Box(
            Modifier.align(Alignment.TopEnd).padding(4.dp).size(20.dp).clip(rememberArtStyleShape(8.dp, CircleShape)).background(colors.toast.copy(alpha = 0.9f))
                .zClickable { onRemove(attachment) },
            contentAlignment = Alignment.Center,
        ) { Icon(ZIcons.X, contentDescription = Texts.REMOVE_ATTACHMENT, tint = material.onSurface, modifier = Modifier.size(12.dp)) }
    }
}

/** 普通文件：图标 + 名字，下面一行是大小或上传状态；失败时多一个重试按钮。 */
@Composable
private fun FileAttachmentChip(attachment: ComposerAttachment, onRemove: (ComposerAttachment) -> Unit, onRetry: (ComposerAttachment) -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val failed = attachment.status == UploadStatus.Failed
    Row(
        Modifier
            .heightIn(min = 32.dp)
            .widthIn(max = 260.dp)
            .clip(rememberArtStyleShape(6.dp, ZRadiusMd))
            .background(material.background)
            .border(1.dp, if (failed) material.error else material.outline, rememberArtStyleShape(6.dp, ZRadiusMd))
            .padding(start = 6.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(attachmentIcon(attachment.mime), contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
        Column(Modifier.weight(1f, fill = false)) {
            Text(attachment.fileName, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                uploadStatusText(attachment),
                style = ZCodeType.uiSm,
                color = if (failed) material.error else colors.foregroundSubtle,
                maxLines = if (failed) 2 else 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (failed) ZIconButton(ZIcons.RotateCw, onClick = { onRetry(attachment) }, size = 24.dp, iconSize = 14.dp, tint = material.onSurface)
        ZIconButton(ZIcons.X, onClick = { onRemove(attachment) }, size = 24.dp, iconSize = 12.dp, tint = colors.foregroundSubtle)
    }
}

private fun uploadStatusText(attachment: ComposerAttachment): String = when (attachment.status) {
    UploadStatus.WaitingSession -> Texts.UPLOAD_WAITING_SESSION
    UploadStatus.Queued -> Texts.UPLOAD_QUEUED
    UploadStatus.Uploading -> Texts.UPLOAD_UPLOADING.replace("{progress}", attachment.progress.toString())
    UploadStatus.Committing -> Texts.UPLOAD_COMMITTING
    UploadStatus.Ready -> AttachmentMetadata.formatSize(attachment.sizeBytes.toLong())
    UploadStatus.Failed -> Texts.UPLOAD_FAILED.replace("{message}", attachment.error ?: "unknown")
}

/**
 * 气泡里已经发出去的附件：只有引用和元信息。图片通过 [loadAttachment] 把内容取回来显示缩略图；
 * 取不回来或不是图片时显示名字。
 */
@Composable
fun SentAttachmentCard(ref: JsonObject, loadAttachment: suspend (JsonObject) -> ByteArray?) {
    val mime = ref.str("mime").orEmpty()
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val thumbnail by produceState<Bitmap?>(initialValue = null, ref) {
        if (mime.startsWith("image/")) value = runCatching { loadAttachment(ref)?.let { decodeThumbnail(it) } }.getOrNull()
    }
    val bitmap = thumbnail
    if (bitmap != null) {
        Image(
            bitmap.asImageBitmap(),
            contentDescription = ref.str("fileName"),
            modifier = Modifier.size(96.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).border(1.dp, material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))),
            contentScale = ContentScale.Crop,
        )
        return
    }
    Row(
        Modifier
            .heightIn(min = 32.dp)
            .widthIn(max = 260.dp)
            .clip(rememberArtStyleShape(6.dp, ZRadiusMd))
            .border(1.dp, material.outline, rememberArtStyleShape(6.dp, ZRadiusMd))
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(attachmentIcon(mime), contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
        Text(ref.str("fileName").orEmpty(), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(AttachmentMetadata.formatSize(ref.long("bytes") ?: 0L), style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1)
    }
}

fun attachmentIcon(mime: String): ImageVector = when {
    mime.startsWith("image/") -> ZIcons.Image
    mime.startsWith("video/") -> ZIcons.Film
    mime.startsWith("text/") || mime == "application/pdf" -> ZIcons.FileText
    else -> ZIcons.File
}

/** 按缩略图的大小解码（边长不超过 256 像素），不把整张原图放进内存。 */
private suspend fun decodeThumbnail(bytes: ByteArray): Bitmap? = withContext(Dispatchers.IO) {
    runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
        var sample = 1
        while (bounds.outWidth / sample > 256 || bounds.outHeight / sample > 256) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
}
