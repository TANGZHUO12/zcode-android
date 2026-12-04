package com.tangzhuo.zcode.ui.composer

import java.util.Locale
import kotlin.math.ceil

/**
 * 附件的元信息规则，照上游 `packages/ui/src/lib/chatAttachmentMetadata.ts`：
 * 按文件名推断类型、大小的显示格式。
 */
object AttachmentMetadata {
    /** 一条消息最多带几个附件（上游 MAX_CHAT_ATTACHMENTS）。 */
    const val MAX_ATTACHMENTS = 8

    fun fileName(pathOrName: String): String =
        pathOrName.split('/', '\\').filter { it.isNotEmpty() }.lastOrNull() ?: pathOrName

    fun inferMime(filename: String): String = when (filename.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
        "md" -> "text/markdown"
        "json" -> "application/json"
        "csv" -> "text/csv"
        "txt", "log" -> "text/plain"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "svg" -> "image/svg+xml"
        "mp4" -> "video/mp4"
        "m4v" -> "video/x-m4v"
        "mov" -> "video/quicktime"
        "webm" -> "video/webm"
        "mkv" -> "video/x-matroska"
        "avi" -> "video/x-msvideo"
        "pdf" -> "application/pdf"
        else -> "application/octet-stream"
    }

    /** 系统给的类型优先；没有就按文件名推断。PDF 的类型写法统一成小写。 */
    fun resolveMime(declared: String?, filename: String): String {
        val mime = declared?.takeIf { it.isNotBlank() } ?: inferMime(filename)
        val essence = mime.substringBefore(';').trim().lowercase(Locale.ROOT)
        return if (essence == "application/pdf") essence else mime
    }

    /** 大小：满 1 MB 显示 MB（满 10 MB 不留小数），否则显示向上取整的 KB。 */
    fun formatSize(sizeBytes: Long): String {
        val mib = sizeBytes / (1024.0 * 1024.0)
        return if (mib >= 1) String.format(Locale.ROOT, "%.${if (mib >= 10) 0 else 1}f MB", mib) else "${ceil(sizeBytes / 1024.0).toLong()} KB"
    }
}
