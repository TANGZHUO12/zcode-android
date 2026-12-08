package com.tangzhuo.zcode.ui.panel

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.tangzhuo.zcode.ui.Texts
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

/**
 * 把一个文件「拿走」的两个动作（1.5.9，用户 2026-12-08 定）：分享给别的 App、存到下载文件夹。
 * 对话里的产物卡片（conversation/Artifacts.kt）和「查看」面板（ViewerPane.kt）共用。
 *
 * 工作区在 App 的私有目录里，别的 App 看不到，所以：
 *  - **分享**用 FileProvider 临时授权一个地址（清单里的 provider；`res/xml/file_paths.xml` 划定了它能给哪些目录的文件）；
 *  - **存到下载文件夹**：有「所有文件访问」权限时直接复制到下载文件夹（重名时自动加序号）；
 *    没有这个权限时不逼用户先去开——弹系统的「保存到」选择器，由用户自己挑地方（和 NAS 工具站的下载是同一种做法）。
 * 两样都只动这一份文件的副本，原文件留在工作区里（它是项目的产物）。
 */
internal class FileActions(private val context: Context, private val saveWithPicker: (String) -> Unit) {
    private val scope = CoroutineScope(SupervisorJob())

    /** 分享给别的 App（系统 share 面板）。 */
    fun share(path: String) {
        val file = File(path)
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
            .setType(DocumentViewer.mimeOf(path))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val opened = runCatching { context.startActivity(Intent.createChooser(intent, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        if (!opened) toast(context, Texts.FILE_SHARE_FAILED)
    }

    /** 存到下载文件夹。 */
    fun saveToDownloads(path: String) {
        val file = File(path)
        if (!file.isFile) {
            toast(context, Texts.FILE_GONE)
            return
        }
        // 已经在下载文件夹里了：不用再存一份。
        val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val alreadyThere = runCatching { file.canonicalPath }.getOrNull()?.let { it == downloads.canonicalPath || it.startsWith(downloads.canonicalPath + "/") } == true
        if (alreadyThere) {
            toast(context, Texts.FILE_ALREADY_IN_DOWNLOADS)
            return
        }
        if (!canWriteSharedDownloads(context)) {
            saveWithPicker(path)
            return
        }
        scope.launch {
            val message = withContext(Dispatchers.IO) {
                runCatching {
                    val target = uniqueTarget(downloads, file.name)
                    file.inputStream().use { input -> target.outputStream().use { output -> input.copyTo(output) } }
                    Texts.FILE_SAVED_TO_DOWNLOADS.replace("{name}", target.name)
                }.getOrElse { error -> Texts.FILE_SAVE_FAILED + "（${error.message ?: error.javaClass.simpleName}）" }
            }
            toast(context, message)
        }
    }

    /** 系统的「保存到」选择器选好了位置：把文件写过去。 */
    fun writeTo(uri: Uri?, path: String?) {
        if (uri == null || path == null) return
        scope.launch {
            val message = withContext(Dispatchers.IO) {
                runCatching {
                    val output = context.contentResolver.openOutputStream(uri) ?: throw IOException("cannot open")
                    File(path).inputStream().use { input -> output.use { input.copyTo(it) } }
                    Texts.FILE_SAVED
                }.getOrElse { error -> Texts.FILE_SAVE_FAILED + "（${error.message ?: error.javaClass.simpleName}）" }
            }
            toast(context, message)
        }
    }

    companion object {
        /**
         * 能不能直接往共享存储的下载文件夹里写：安卓 11 起靠「所有文件访问」；安卓 10 是一项普通的存储权限
         * （和设置 → 权限页是同一个判断）。
         */
        fun canWriteSharedDownloads(context: Context): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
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

        private fun toast(context: Context, text: String) {
            Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
        }
    }
}

/**
 * 在界面里拿一份可用的 [FileActions]。「保存到」选择器要事先登记，所以用这个函数在 Composable 里创建。
 */
@Composable
internal fun rememberFileActions(): FileActions {
    val context = LocalContext.current.applicationContext
    // 用户在「保存到」选择器里选好了之后，才知道该写到哪个地址：把「要存的文件」先记下，
    // 选好的地址和它配成一对，由下面的 LaunchedEffect 去写（回调里拿不到下面那个 actions：它要等这个 launcher 建好才有）。
    var pendingPath by remember { mutableStateOf<String?>(null) }
    var picked by remember { mutableStateOf<Pair<Uri?, String?>?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument()) { uri ->
        picked = uri to pendingPath
        pendingPath = null
    }
    val actions = remember(launcher) {
        FileActions(context) { path ->
            pendingPath = path
            launcher.launch(File(path).name)
        }
    }
    LaunchedEffect(picked) {
        picked?.let { (uri, path) ->
            actions.writeTo(uri, path)
            picked = null
        }
    }
    return actions
}
