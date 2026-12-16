package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import kotlin.math.ceil

/**
 * 附件的分片上传，照上游 `packages/ui/src/v4/attachmentUploadTransaction.ts`。
 *
 * 附件的内容不能直接放进命令里，要先走一个上传事务换成引用（`zcode-artifact://…`），再把引用随消息发出。
 * 事务分三步：登记（begin）→ 逐片上传（chunk，每片 384 KiB）→ 提交（commit）。中途出错就中止（abort）。
 * 登记时服务端如果发现同样的内容已经传过，会直接返回引用。
 */
class AttachmentUploader(private val services: ZCodeServices) {
    /** 附件太大。这句话会显示在输入框的附件上，文案在 ui/StringsSettings，按当前界面语言取。 */
    class TooLargeException(sizeBytes: Int) :
        Exception(StringsSettings.UPLOAD_TOO_LARGE.replace("{limit}", (MAX_BYTES / (1024 * 1024)).toString()).replace("{size}", (sizeBytes / (1024 * 1024.0)).toString()))

    class UploadException(message: String) : Exception(message)

    enum class Phase { Uploading, Committing }

    fun interface Progress {
        fun onProgress(phase: Phase, uploadedBytes: Int, totalBytes: Int)
    }

    /**
     * 上传一个附件，返回它的引用（`ref`）。上传期间通过 [onProgress] 报告进度。
     * 调用方负责保证 [sessionId] 是一个已经存在的会话——上传是挂在会话上的。
     */
    suspend fun put(workspacePath: String, sessionId: String, fileName: String, mime: String, bytes: ByteArray, onProgress: Progress): String {
        if (bytes.size > MAX_BYTES) throw TooLargeException(bytes.size)
        val uploadId = "upload-" + UUID.randomUUID()
        val totalChunks = ceil(bytes.size / CHUNK_BYTES.toDouble()).toInt().coerceAtLeast(1)
        var began = false
        try {
            val begin = services.attachmentBegin(
                workspacePath, sessionId, uploadId, fileName, mime, bytes.size, totalChunks, "sha256:" + sha256(bytes),
            )
            began = true
            if (begin.str("state") == "committed") {
                onProgress.onProgress(Phase.Committing, bytes.size, bytes.size)
                return begin.str("ref") ?: throw UploadException(StringsSettings.UPLOAD_NO_REF)
            }
            var next = begin.int("nextChunkIndex") ?: 0
            if (next > totalChunks) throw UploadException(StringsSettings.UPLOAD_BAD_PROGRESS)
            onProgress.onProgress(Phase.Uploading, minOf(next * CHUNK_BYTES, bytes.size), bytes.size)
            while (next < totalChunks) {
                val from = next * CHUNK_BYTES
                val part = bytes.copyOfRange(from, minOf(from + CHUNK_BYTES, bytes.size))
                val result = services.attachmentChunk(workspacePath, sessionId, uploadId, next, Base64.getEncoder().encodeToString(part))
                val expected = next + 1
                next = result.int("nextChunkIndex") ?: throw UploadException(StringsSettings.UPLOAD_NO_PROGRESS)
                if (next != expected) throw UploadException(StringsSettings.UPLOAD_BAD_PROGRESS)
                onProgress.onProgress(Phase.Uploading, minOf(next * CHUNK_BYTES, bytes.size), bytes.size)
            }
            onProgress.onProgress(Phase.Committing, bytes.size, bytes.size)
            return services.attachmentCommit(workspacePath, sessionId, uploadId).str("ref") ?: throw UploadException(StringsSettings.UPLOAD_NO_REF)
        } catch (error: Exception) {
            // 已经登记过的，把暂存的内容撤掉，免得服务端留着一份永远用不上的半成品。
            // 上传是因为协程被取消而中断时（用户删掉了这个附件）也要撤，所以这段不受取消影响。
            if (began) withContext(NonCancellable) {
                runCatching { services.attachmentAbort(workspacePath, sessionId, uploadId) }
                    .onFailure { Log.w(TAG, "aborting the upload failed", it) }
            }
            throw error
        }
    }

    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    companion object {
        private const val TAG = "AttachmentUploader"

        /** 384 KiB 能被 3 整除：除末片外 base64 里没有填充，给两层封装留足了空间（单帧上限 1 MiB）。 */
        const val CHUNK_BYTES = 384 * 1024

        /** 协议规定的单个附件上限（PROTOCOL_V4_LIMITS.attachmentMaxBytes）。 */
        const val MAX_BYTES = 20 * 1024 * 1024
    }
}
