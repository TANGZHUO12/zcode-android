package com.tangzhuo.zcode.engine

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File
import java.util.zip.ZipInputStream

/**
 * 把 assets 里的 engine.zip 解压到 files/engine/<版本>，每个引擎版本只做一次。在 :engine 进程里执行。
 * 做法与 DSH-Android 的 EngineInstaller 相同。
 */
object EngineInstaller {
    private const val TAG = "EngineInstaller"

    /** assets/engine.sha256 的前 16 位十六进制作为版本目录名。 */
    fun version(context: Context): String =
        context.assets.open("engine.sha256").bufferedReader().readText().trim().take(16)

    fun install(context: Context): File {
        contextRef = context
        val version = version(context)
        val root = EnginePaths.engineRoot(context)
        val dir = File(root, version)
        val marker = File(dir, ".installed")
        if (!marker.exists()) {
            Log.i(TAG, "installing engine $version")
            root.listFiles()?.filter { it.name != version }?.forEach { it.deleteRecursively() }
            dir.deleteRecursively()
            dir.mkdirs()
            ZipInputStream(context.assets.open("engine.zip").buffered()).use { zip ->
                generateSequence { zip.nextEntry }.forEach { e ->
                    val out = File(dir, e.name).canonicalFile
                    require(out.path.startsWith(dir.canonicalPath)) { "bad entry ${e.name}" }
                    if (e.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { zip.copyTo(it) }
                    }
                }
            }
            marker.writeText(version)
            Log.i(TAG, "engine $version installed")
        }
        linkTools(context)
        return dir
    }

    /**
     * 在 files/bin 下给自带的三个可执行文件建链接（node、rg、bash），让它们能按普通名字被 PATH 找到；
     * 同时把之前版本留下的、已经不能用的链接清掉。
     *
     * 安卓每次覆盖安装都会换一个库目录（nativeLibraryDir），旧目录随即被系统删掉，上一次建的链接就全成了死链。
     * 这里凡是「指向已经不存在的文件」的链接一律删掉。
     *
     * **BusyBox 不再用了**（2026-12-05 在 P26 上查明）：Alpine 那个 busybox-static 是「静态 PIE」，在这台手机的
     * 系统调用过滤下，一执行具体的工具（`head`、`ls`、`busybox true`）就被 SIGSYS 杀掉，而且它一死会把整个命令会话
     * 一起带走（模型看到的就是「所有命令都没有输出」）。只有 `busybox --help` 这种还没进到工具里的调用能活。
     * 系统自带的 /system/bin 里的工具（toybox 的两百来个命令，加 awk、unzip 这些独立程序）在我们自己的进程里
     * 是能执行的（同一轮探测：cat、head、grep、sed、find、cp、mv、rm、tar、gzip、awk、unzip 全部正常），
     * 所以命令一律走 /system/bin。BusyBox 的链接要主动删掉——它们排在 PATH 前面，会把系统的好命令遮住。
     */
    private fun linkTools(context: Context) {
        val bin = EnginePaths.binDir(context).apply { mkdirs() }
        val nativeDir = context.applicationInfo.nativeLibraryDir
        // 先清死链和旧的 BusyBox 链接。
        var removed = 0
        runCatching {
            bin.listFiles()?.forEach { file ->
                val target = runCatching { Os.readlink(file.path) }.getOrNull() ?: return@forEach
                if (!File(target).exists() || File(target).name == "libbusybox.so") {
                    if (file.delete()) removed++
                }
            }
        }.onFailure { Log.w(TAG, "clean stale links failed", it) }
        mapOf("rg" to "librg.so", "node" to "libdshnode.so", "bash" to "libbash.so").forEach { (name, lib) ->
            val link = File(bin, name)
            val target = File(nativeDir, lib)
            if (!target.exists()) {
                Log.w(TAG, "$lib missing in nativeLibraryDir")
                return@forEach
            }
            runCatching { if (Os.readlink(link.path) == target.path) return@forEach }
            link.delete()
            Os.symlink(target.path, link.path)
        }
        Log.i(TAG, "tools linked (removed $removed stale links)")
        writeBashEnv(context)
    }

    /**
     * 生成一份 bash 启动文件（files/bin/bash-env.sh）：把系统命令的路径**预先登记**给 bash，让它不用去 PATH 里找。
     *
     * 为什么必须这样（2026-12-05 在 P26 上查明）：这台手机的系统调用过滤会拦掉 bash「在 PATH 里查找命令」时用的那个系统调用，
     * 一查就 SIGSYS，而且进程直接死、连已经打印的输出都丢（模型看到的就是「所有命令都没有输出」）。
     * 而用**绝对路径**执行同一个程序是正常的：`/system/bin/head` 能跑，裸的 `head` 就死。
     * `hash -p <路径> <名字>` 让 bash 记住路径、不再查找，之后裸命令就等于走绝对路径 —— 实测 head、ls、cat、awk、sed、find、tar、node 全部恢复正常。
     * 这份文件由 BASH_ENV 指给每条 bash 命令（见 EngineEnv）。里面的命令清单每次启动按系统实际有的重新生成。
     */
    private fun writeBashEnv(context: Context) {
        val bin = EnginePaths.binDir(context)
        val lines = mutableListOf(
            "# 由 EngineInstaller 生成：预先登记命令路径，绕开系统过滤拦掉的 PATH 查找。不要手改。",
            // 被加载就留下一个标记文件：排查“到底哪一层没生效”时看它（在 HOME/.zcode 下，界面上能读）。
            ": > \"${'$'}HOME/.zcode/shell-env.loaded\" 2>/dev/null",
            "PATH=\"${bin.path}:/system/bin:/system/xbin\"",
            "export PATH",
        )
        // toybox 的命令清单**内置在代码里**，不在运行时去问 /system/bin/toybox。
        // 原因（2026-12-05 在 P26 上查明）：App 自己的进程里用 ProcessBuilder 起 /system/bin 的程序并不可靠，
        // 拿回来的列表是空的，于是只有下面手写的那一小串被登记，ls/cat/head 全都不在，裸命令照样被杀。
        // 这份清单是从设备上 /system/bin/toybox 的输出去重排好的（201 个）。
        val applets = listOf(
            "acpi", "base64", "basename", "blkdiscard", "blkid", "blockdev", "brctl", "cal",
            "cat", "chattr", "chcon", "chgrp", "chmod", "chown", "chroot", "chrt",
            "cksum", "clear", "cmp", "comm", "cp", "cpio", "cut", "date",
            "dd", "devmem", "df", "diff", "dirname", "dmesg", "dos2unix", "du",
            "echo", "egrep", "env", "expand", "expr", "fallocate", "false", "fgrep",
            "file", "find", "flock", "fmt", "free", "freeramdisk", "fsfreeze", "fsync",
            "getconf", "getenforce", "getfattr", "getopt", "grep", "groups", "gunzip", "gzip",
            "head", "help", "hostname", "hwclock", "i2cdetect", "i2cdump", "i2cget", "i2cset",
            "iconv", "id", "ifconfig", "inotifyd", "insmod", "install", "ionice", "iorenice",
            "iotop", "kill", "killall", "ln", "load_policy", "log", "logger", "logname",
            "losetup", "ls", "lsattr", "lsmod", "lsof", "lspci", "lsusb", "makedevs",
            "md5sum", "microcom", "mkdir", "mkfifo", "mknod", "mkswap", "mktemp", "modinfo",
            "modprobe", "more", "mount", "mountpoint", "mv", "nbd-client", "nc", "netcat",
            "netstat", "nice", "nl", "nohup", "nproc", "nsenter", "od", "partprobe",
            "paste", "patch", "pgrep", "pidof", "ping", "ping6", "pivot_root", "pkill",
            "pmap", "printenv", "printf", "prlimit", "ps", "pwd", "pwdx", "readelf",
            "readlink", "realpath", "renice", "restorecon", "rev", "rfkill", "rm", "rmdir",
            "rmmod", "rtcwake", "runcon", "sed", "sendevent", "seq", "setenforce", "setfattr",
            "setsid", "sha1sum", "sha224sum", "sha256sum", "sha384sum", "sha512sum", "sleep", "sort",
            "split", "stat", "strings", "stty", "swapoff", "swapon", "sync", "sysctl",
            "tac", "tail", "tar", "taskset", "tee", "test", "time", "timeout",
            "top", "touch", "tr", "traceroute", "traceroute6", "true", "truncate", "tty",
            "tunctl", "uclampset", "ulimit", "umount", "uname", "uniq", "unix2dos", "unlink",
            "unshare", "uptime", "usleep", "uudecode", "uuencode", "uuidgen", "vconfig", "vi",
            "vmstat", "watch", "wc", "which", "whoami", "xargs", "xxd", "yes",
            "zcat",
        )
        // toybox 的工具列表之外，安卓系统里还有一批独立的命令（pm、settings、logcat 这些）。它们也要预先登记：
        // 否则 bash 找不到时会去 /system/bin 里搜——一搜就被系统杀掉（159），把整条命令会话带走。
        val extraSystem = listOf(
            "awk", "unzip", "sh", "toybox", "pm", "am", "cmd", "dumpsys", "settings", "getprop", "setprop",
            "logcat", "screencap", "screenrecord", "input", "app_process", "dalvikvm", "dexdump", "sqlite3",
            "id", "whoami", "kill", "top", "ps", "mount", "umount", "getenforce", "setenforce", "ip", "ifconfig",
            "ping", "netstat", "nslookup", "iw", "tcpdump", "su", "linker", "logwrapper",
        )
        val systemCommands = (applets + extraSystem).distinct()
        for (name in systemCommands) {
            lines += "hash -p /system/bin/$name $name 2>/dev/null"
        }
        for (name in listOf("node", "rg", "bash")) {
            lines += "hash -p ${bin.path}/$name $name 2>/dev/null"
        }
        // 这份文件放在 HOME/.zcode/ 下，不放 files/bin：files/bin 是受保护目录，命令里提到它会被文件护栏直接拒绝，
        // 而且 bash 去 source 也容易被权限层挡住（2026-12-05 实测：放在 files/bin 时 command -v ls 一直是空的）。
        val home = EnginePaths.homeDir(contextRef ?: return)
        val envDir = File(home, ".zcode").apply { mkdirs() }
        val file = File(envDir, "shell-env.sh")
        runCatching { file.writeText(lines.joinToString("\n") + "\n") }
            .onSuccess { Log.i(TAG, "bash env written (${systemCommands.size} system commands)") }
            .onFailure { Log.w(TAG, "bash env write failed", it) }
        writeLoginShellProfile(file)
    }

    /**
     * 让**登录 shell** 也加载上面那份文件。
     *
     * 为什么必须单独做（2026-12-05 在 P26 上查明）：智能体跑命令用的是 `bash --login -c …`（登录 shell），
     * 而登录 shell 读的是 `~/.bash_profile` / `~/.profile`，**不读 `BASH_ENV`**（那只有非登录 shell 读）。
     * 所以只有 BASH_ENV 时，模型执行的裸命令仍然会在「PATH 查找」那一步被系统杀掉（退出码 159 / SIGSYS），
     * 而人工用 `bash -c`（非登录）试却是好的——两头对不上就是这么来的。
     *
     * 做法：在 HOME（App 私有目录的 files/home）的 `~/.bash_profile` 里加一段带标记的引用；
     * 文件本来没有就新建，已经有一段（用户自己的）就追加在末尾，不覆盖用户内容。
     */
    private fun writeLoginShellProfile(bashEnv: File) {
        val home = EnginePaths.homeDir(contextRef ?: return)
        runCatching {
            val profile = File(home, ".bash_profile")
            val marker = "# zcode-android-shell-env"
            val block = """
                |$marker （由 App 生成：预先登记命令路径，绕开系统拦掉的 PATH 查找；删掉这一段就会退回系统默认行为）
                |: > "${'$'}HOME/.zcode/profile.loaded" 2>/dev/null
                |if [ -f "${bashEnv.path}" ]; then . "${bashEnv.path}"; fi
                |""".trimMargin()
            val existing = if (profile.exists()) profile.readText() else ""
            val next = when {
                existing.contains(marker) -> existing.substringBefore(marker).trimEnd() + "\n\n" + block + "\n"
                existing.isBlank() -> block + "\n"
                else -> existing.trimEnd() + "\n\n" + block + "\n"
            }
            profile.writeText(next)
            Log.i(TAG, "login shell profile written")
        }.onFailure { Log.w(TAG, "login shell profile write failed", it) }
    }

    /** 当前安装用的 Context（[install] 时记下来，给 [writeLoginShellProfile] 定位 HOME 用）。 */
    private var contextRef: Context? = null
}
