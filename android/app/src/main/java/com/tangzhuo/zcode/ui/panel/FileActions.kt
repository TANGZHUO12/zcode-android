package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.settings.readSystemGrants
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 把一个文件「拿走」的两个动作（1.5.9，用户 2026-12-08 定）：分享给别的 App、存到下载文件夹。
 * 对话里的产物卡片（conversation/Artifacts.kt）和「查看」面板（ViewerPane.kt）共用。
 *
 * 工作区在 App 的私有目录里，别的 App 看不到，所以：
 *  - **分享**用 FileProvider 临时授权一个地址（清单里的 provider；`res/xml/file_paths.xml` 划定了它能给哪些目录的文件），不要任何权限；
 *  - **存到下载文件夹**：复制到手机的下载文件夹（重名时自动加序号），存完的提示里写明文件放在哪了。
 *    规矩（用户 2026-12-09 定）：**没开「所有文件访问」就不存**，直接提示没权限、去哪儿开；开了才存
 *    （「仅 Download」和「整个存储」两档都包含下载文件夹）。安卓 10 起，往下载文件夹里新建自己写的文件其实不要任何权限，
 *    但「能不能存」必须和「设置 → 权限」里那个开关对得上——不能让用户以为没授权也能往共享存储里写。
 * 两样都只动这一份文件的副本，原文件留在工作区里（它是项目的产物）。
 */
internal class FileActions(private val context: Context, private val allowedRoots: List<String>) {
    // 协程跑在主线程上：复制文件那一步单独切到后台，回到主线程之后才弹提示。
    // 安卓只许在主线程上弹提示——1.5.9 在后台线程上弹，点一次「存到下载」就崩一次（2026-12-09 真机，崩溃记录里是
    // 「Can't toast on a thread that has not called Looper.prepare()」）。
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** 分享给别的 App（系统 share 面板）。 */
    fun share(path: String) {
        val file = fileWithinRoots(path, allowedRoots)
        if (file == null) {
            toast(context, Texts.FILE_SHARE_FAILED)
            return
        }
        if (!file.isFile) {
            toast(context, Texts.FILE_GONE)
            return
        }
        val uri = runCatching { FileProvider.getUriForFile(context, "${context.packageName}.files", file) }.getOrNull()
        if (uri == null) {
            toast(context, Texts.FILE_SHARE_FAILED)
            return
        }
        val intent = Intent(Intent.ACTION_SEND)
            .setType(DocumentViewer.mimeOf(file.path))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val opened = runCatching { context.startActivity(Intent.createChooser(intent, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        if (!opened) toast(context, Texts.FILE_SHARE_FAILED)
    }

    /** 存到下载文件夹。 */
    fun saveToDownloads(path: String) {
        val file = fileWithinRoots(path, allowedRoots)
        if (file == null) {
            toast(context, Texts.FILE_SAVE_FAILED)
            return
        }
        if (!file.isFile) {
            toast(context, Texts.FILE_GONE)
            return
        }
        val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        // 已经在下载文件夹里了：不用再存一份。
        val alreadyThere = runCatching { file.canonicalPath }.getOrNull()?.let { it == downloads.canonicalPath || it.startsWith(downloads.canonicalPath + "/") } == true
        if (alreadyThere) {
            toast(context, Texts.FILE_ALREADY_IN_DOWNLOADS)
            return
        }
        // 没开「所有文件访问」：不存，说清楚去哪儿开（和「设置 → 权限」里那个开关是同一个判断，现读、不缓存）。
        if (!readSystemGrants(context).allFiles) {
            toast(context, Texts.FILE_SAVE_NEED_PERMISSION)
            return
        }
        scope.launch {
            val message = withContext(Dispatchers.IO) {
                runCatching {
                    val target = uniqueTarget(downloads, file.name)
                    try {
                        file.inputStream().use { input -> target.outputStream().use { output -> input.copyTo(output) } }
                    } catch (error: Exception) {
                        // 没存成就别留下半个文件。
                        target.delete()
                        throw error
                    }
                    // 留在下载文件夹里的文件名可能带了序号（重名时不覆盖别人的文件），提示里说真名。
                    Texts.FILE_SAVED_TO_DOWNLOADS.replace("{name}", target.name)
                }.getOrElse { error ->
                    StringsChat.FILE_SAVE_FAILED_WITH_REASON
                        .replace("{message}", Texts.FILE_SAVE_FAILED)
                        .replace("{reason}", error.message ?: error.javaClass.simpleName)
                }
            }
            toast(context, message)
        }
    }

    companion object {
        /** 读、分享、复制前都重新解析 canonical 落点；卡片出现后换成越界软链也不能绕过。 */
        internal fun fileWithinRoots(path: String, roots: List<String>): File? {
            if (path.isBlank() || roots.isEmpty()) return null
            val file = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
            val allowed = roots.any { root ->
                val realRoot = runCatching { File(root).canonicalPath }.getOrNull()
                realRoot != null && realRoot != "/" && (file.path == realRoot || file.path.startsWith(realRoot.trimEnd('/') + "/"))
            }
            return file.takeIf { allowed }
        }

        /** 下载文件夹里的目标文件：重名时加「 (2)」「 (3)」，不覆盖别人的文件。 */
        internal fun uniqueTarget(dir: File, name: String): File {
            val dot = name.lastIndexOf('.')
            val base = if (dot > 0) name.substring(0, dot) else name
            val extension = if (dot > 0) name.substring(dot) else ""
            var candidate = File(dir, name)
            var index = 2
            while (candidate.exists()) {
                candidate = File(dir, "$base ($index)$extension")
                index++
            }
            return candidate
        }

        /** 弹一句提示。不管从哪个线程调，都回到主线程再弹（安卓只许在主线程上弹）。显示得久一点：这些话要说清文件存到哪了。 */
        private fun toast(context: Context, text: String) {
            ContextCompat.getMainExecutor(context).execute { Toast.makeText(context, text, Toast.LENGTH_LONG).show() }
        }
    }
}

/** 在界面里拿一份可用的 [FileActions]。 */
@Composable
internal fun rememberFileActions(allowedRoots: List<String>): FileActions {
    val context = LocalContext.current.applicationContext
    return remember(context, allowedRoots) { FileActions(context, allowedRoots) }
}
