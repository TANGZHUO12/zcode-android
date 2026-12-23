package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File

/**
 * Android bridge for the Poppler runtime installer (see pure-JVM [PopplerRuntime] for all logic).
 *
 * Called from EngineInstaller.install AFTER linkTools (linkTools never touches the three Poppler names):
 * - Poppler ELF programs stay in protected nativeLibraryDir: libpoppler.so, libzcpdftotext.so,
 *   libzcpdftoppm.so, libzcpdfinfo.so, and the controlled wrapper libzcpopplerwrap.so.
 * - Data comes from assets/poppler-runtime.zip + .sha256 + .manifest.json (from engine/out).
 * - Installs into files/poppler/versions/<full sha256>, makes all payload files read-only, and switches
 *   files/poppler/current plus the three files/bin controlled-entry links atomically with rollback.
 * - Failure only logs and returns null: links/version are rolled back where possible and never block engine startup;
 *   after failure (including early return before PopplerRuntime.install), dead files/bin entry symlinks into a removed
 *   old nativeLibraryDir are unlinked (only the three TOOLS symlinks whose target no longer exists; non-symlink files kept).
 */
object PopplerRuntimeInstaller {
    private const val TAG = "PopplerRuntimeInstaller"
    private const val ASSET = "poppler-runtime"

    fun shipped(context: Context): Boolean {
        val nativeDir = context.applicationInfo.nativeLibraryDir
        val required = listOf(PopplerRuntime.WRAPPER_LIB, "libpoppler.so") + PopplerRuntime.NATIVE_TOOL_LIBS.values
        return required.all { name -> File(nativeDir, name).isFile }
    }

    fun install(context: Context): File? {
        if (!shipped(context)) {
            runCatching { PopplerRuntime.cleanupDeadToolLinks(context.filesDir) { msg -> Log.w(TAG, msg) } }
            return null
        }
        val result = runCatching {
            val shaText = context.assets.open("$ASSET.sha256").bufferedReader().use { it.readText() }
            val manifestText = context.assets.open("$ASSET.manifest.json").bufferedReader().use { it.readText() }
            PopplerRuntime.install(
                filesDir = context.filesDir,
                nativeDir = File(context.applicationInfo.nativeLibraryDir),
                zipAsset = { context.assets.open("$ASSET.zip") },
                sha256Text = shaText,
                manifestText = manifestText,
                log = { msg -> Log.w(TAG, msg) },
            )?.also { dir ->
                Log.i(TAG, "Poppler runtime ready at ${dir.name} (current -> versions/${dir.name})")
            }
        }.onFailure { error ->
            Log.w(TAG, "Poppler runtime install threw unexpectedly", error)
        }.getOrNull()
        if (result == null) {
            // 核心 PopplerRuntime.install 失败时已做过同一清理（幂等）；此处兜底覆盖读 assets 抛异常等未进入核心安装的路径。
            runCatching { PopplerRuntime.cleanupDeadToolLinks(context.filesDir) { msg -> Log.w(TAG, msg) } }
        }
        return result
    }
}
