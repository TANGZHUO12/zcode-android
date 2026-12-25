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

    /**
     * 这个安装包自带哪几份受管技能（引擎目录里 `skills/` 下的内置技能，以及 `cli/skills/` 下随 CLI 工具启停的随行技能）。
     * 引擎启动或工具启停时会按安装包里的那份同步和还原（用户改了、删了都会回来），所以设置里它们只能开关、不能单独删除。
     * 界面进程里也可以调：只是读两个目录，不解压也不改东西。
     */
    fun builtinSkillNames(context: Context): Set<String> {
        val engineDir = File(EnginePaths.engineRoot(context), version(context))
        fun namesIn(dir: File): Set<String> =
            dir.list()?.filter { File(dir, it).resolve("SKILL.md").isFile }?.toSet() ?: emptySet()
        return namesIn(File(engineDir, "skills")) + namesIn(File(File(engineDir, "cli"), "skills"))
    }

    fun install(context: Context, cancelCheck: () -> Boolean = { false }): File {
        val dir = installAssetZip(context, "engine", EnginePaths.engineRoot(context), "engine", cancelCheck = cancelCheck)
        cancelIfRequested(cancelCheck)
        linkTools(context)
        // 内置 Poppler（pdftotext / pdftoppm / pdfinfo）：数据解到 files/poppler/versions/<完整 sha256> 并设只读，
        // files/poppler/current 与 files/bin 三个入口全部走 ToolchainLinks.replace 原子切换（不进 linkTools、不删 siblings），
        // 失败回滚优先保留仍指向现存目标的旧链接，并仅清理指向已消失旧 nativeDir 的这三个死入口软链；真身三程序仍是 nativeLibraryDir 里的 libzcpdftotext.so / libzcpdftoppm.so / libzcpdfinfo.so。
        PopplerRuntimeInstaller.install(context)
        // git 自己带的脚本和我们的 https 远端助手（1.6.2）：链接指向引擎目录里的 git-core/。
        linkGitTools(context, dir)
        // 在手机上编安卓 App 的工具包（d8、apksigner 的 jar 等），见 BuildToolsInstaller。
        BuildToolsInstaller.install(context)
        cancelIfRequested(cancelCheck)
        // Go 工具链的标准库源码和工具链接，见 GoToolchain。安装包里没带 Go 时什么也不做。
        GoToolchain.install(context)
        cancelIfRequested(cancelCheck)
        // GCC 16.2.0 的数据树（assets/gcc/gcc-runtime.tar.xz → files/gcc/<版本>/）、files/gcc/current 和
        // files/bin 里的链接，见 GccToolchain。安装包里没带 GCC 时什么也不做；解压失败只记日志，不影响引擎启动。
        GccToolchain.install(context, cancelCheck)
        cancelIfRequested(cancelCheck)
        // CMake 4.5 / CTest / Ninja 的资源（assets/cmake-runtime.zip → files/cmake/<版本>/）与稳定视图
        // files/share/cmake-4.5、files/share/zcode-cmake，见 CmakeToolchain。必须在 GCC 之后装：
        // 工具链文件依赖 files/gcc/current 和 files/bin/zc-gcc / zc-g++。
        CmakeToolchain.install(context)
        cancelIfRequested(cancelCheck)
        // 精简 GDB 的运行数据（assets/gdb/gdb-runtime.tar.xz → files/gdb/<版本>/），见 GdbToolchain。
        // 不建 files/bin/gdb：模型只能经引擎里的结构化 gdb_* 工具使用，拿不到 GDB 命令行。
        GdbToolchain.install(context)
        cancelIfRequested(cancelCheck)
        // protoc 的标准 .proto 库（assets/protoc-include.zip → files/protoc/<版本>/），见 ProtocInclude。
        // 安装包里没带 protoc 时什么也不做；解压失败只记日志，不影响引擎启动。
        ProtocInclude.install(context)
        cancelIfRequested(cancelCheck)
        // 外置工具 cc 编纯 C 库用的 glibc 2.31 / 2.41 头（引擎目录里的 glibc-include/*.tar.xz →
        // 同目录下 231/、241/），见 GlibcInclude。每套只解一次，失败只记日志，不影响引擎启动。
        GlibcInclude.install(context, dir, cancelCheck)
        return dir
    }

    private fun cancelIfRequested(cancelCheck: () -> Boolean) {
        if (cancelCheck() || Thread.currentThread().isInterrupted) throw java.io.InterruptedIOException("engine install cancelled")
    }

    /**
     * 把 assets 里的一对文件（`[name].zip`、`[name].sha256`）解压到 [root]/<指纹的前 16 位>，每个版本只解一次；
     * 换了版本就把别的版本的目录删掉。`.installed` 必须是普通文件才算已安装；解压一律先进同文件系统的 staging 目录，
     * 在 staging 里写好 `.installed` 并核对标记是普通文件后，才整体原子 rename 就位；失败/中断清 staging，不留半成品目录与坏标记。
     */
    internal fun installAssetZip(
        context: Context,
        name: String,
        root: File,
        label: String,
        deleteOld: Boolean = true,
        cancelCheck: () -> Boolean = { false },
    ): File {
        val version = context.assets.open("$name.sha256").bufferedReader().readText().trim().take(16)
        return installAssetZipInto(root, version, label, { context.assets.open("$name.zip") }, deleteOld, cancelCheck)
    }

    /** 纯 JVM 可测的安装核心：staging 解压 → 写标记 → 原子就位 → 清理旧版本；任何失败清 staging 并原样抛出。 */
    internal fun installAssetZipInto(
        root: File,
        version: String,
        label: String,
        openZip: () -> java.io.InputStream,
        deleteOld: Boolean = true,
        cancelCheck: () -> Boolean = { false },
    ): File {
        val dir = File(root, version)
        val marker = File(dir, ".installed")
        if (marker.isFile) return dir
        cancelIfRequested(cancelCheck)
        Log.i(TAG, "installing $label $version")
        root.mkdirs()
        val staging = File(root, ".staging-$label-$version-${java.util.UUID.randomUUID()}")
        try {
            ToolchainLinks.deleteTree(staging)
            if (!staging.mkdirs()) throw IllegalStateException("cannot create staging directory ${staging.path}")
            ZipInputStream(openZip().buffered()).use { zip ->
                while (true) {
                    cancelIfRequested(cancelCheck)
                    val e = zip.nextEntry ?: break
                    val out = File(staging, e.name).canonicalFile
                    val base = staging.canonicalPath.trimEnd(File.separatorChar)
                    require(out.path == base || out.path.startsWith(base + File.separator)) { "bad entry ${e.name}" }
                    if (e.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs()
                        out.outputStream().use { output -> zip.copyTo(output) }
                    }
                    zip.closeEntry()
                }
            }
            cancelIfRequested(cancelCheck)
            val stagedMarker = File(staging, ".installed")
            stagedMarker.writeText(version)
            if (!stagedMarker.isFile) throw IllegalStateException("marker is not a regular file for $label")
            if (!ToolchainLinks.replaceDirectory(staging, dir)) {
                throw IllegalStateException("cannot publish staged $label to ${dir.path}")
            }
        } finally {
            // 已 publish 的 staging 不存在；失败/取消时把 staging 清干净，不留半截文件或坏软链。
            if (staging.exists() || ToolchainLinks.isSymlink(staging)) ToolchainLinks.deleteTree(staging)
        }
        if (deleteOld) {
            root.listFiles()?.filter { it.name != version && !it.name.startsWith(".") }?.forEach { ToolchainLinks.deleteTree(it) }
        }
        Log.i(TAG, "$label $version installed")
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
                // Poppler 三入口的生命周期完全由 PopplerRuntimeInstaller 用 ToolchainLinks.replace 原子管理，linkTools 不碰。
                if (PopplerRuntime.TOOLS.contains(file.name)) return@forEach
                val target = runCatching { Os.readlink(file.path) }.getOrNull() ?: return@forEach
                if (!File(target).exists() || File(target).name == "libbusybox.so") {
                    if (file.delete()) removed++
                }
            }
        }.onFailure { Log.w(TAG, "clean stale links failed", it) }
        // 命令行的工具（1.5.4 加，Termux 的 bionic 程序，打包时把自己的 RUNPATH 改成了 $ORIGIN，所以裸链接就能跑，
        // 脚本里也能用）：patch、make、tree、zip、xz、jq。程序名和库名不同的那几个，名字见 tools/fetch-build-tools.py 的 PROGRAMS。
        mapOf(
            "rg" to "librg.so",
            "node" to "libdshnode.so",
            "bash" to "libbash.so",
            "patch" to "libpatch.so",
            "make" to "libmake.so",
            "tree" to "libtreebin.so",
            "zip" to "libzipbin.so",
            "xz" to "libxzbin.so",
            "jq" to "libjqbin.so",
            // 内置 YQ（1.7.6，tools/build-yq.py 从官方 v4.55.1 源码按 Android/arm64 重建的 libyq.so）：
            // 受限入口随二进制生效；不是外置 CLI、不在「设置 → CLI」，也不进 zc-tool builtin 名单。
            // 覆盖安装换 nativeLibraryDir 后，上面的死链清理会把旧链接删掉，下面这一轮再重建 files/bin/yq。
            "yq" to "libyq.so",
            // 7-Zip（1.6.1）：压缩解压 7z / zip 等，也能解 rar / zstd，只带包里的 7zz 一个程序（见 tools/fetch-build-tools.py）。
            "7zz" to "lib7zz.so",
            // protoc（Protocol Buffers 的编译器，1.7.x）：和上面这些同一条流水线取的 Termux 程序（tools/fetch-build-tools.py）。
            // 程序文件叫 libprotocbin.so（libprotoc.so 是库的名字）；三个 upb 插件在 files/bin 里必须是 protoc-gen-upb 这种
            // 名字：protoc 按 protoc-gen-<名字> 在 PATH 里找插件。标准 .proto 库由 ProtocInclude 解到 files/protoc/。
            "protoc" to "libprotocbin.so",
            "protoc-gen-upb" to "libprotocgenupb.so",
            "protoc-gen-upb_minitable" to "libprotocgenupbminitable.so",
            "protoc-gen-upbdefs" to "libprotocgenupbdefs.so",
            // C 工程（1.5.8，tools/native/）：cc / gcc 是同一个垫片（按被叫的名字办事），ar / ranlib 同理；
            // tcc 是编译器本体；zc-run 是启动器（编出来的「程序」是导出了 main 的共享库，由它加载后调用）。
            "cc" to "libzccc.so",
            "gcc" to "libzccc.so",
            "tcc" to "libtccbin.so",
            "ar" to "libzcar.so",
            "ranlib" to "libzcar.so",
            "zc-run" to "libzcrun.so",
            "zc-tool" to "libzctool.so",
            // Go（1.5.9，tools/fetch-go-toolchain.py）：PATH 上只放两个入口。compile / link / asm / vet 这些工具不放在这里，
            // 它们由 GoToolchain 用符号链接摆进 GOROOT 自己的工具目录——Go 有个工具就叫 link，放进来会遮住系统的 link。
            "go" to "libzcgo.so",
            "gofmt" to "libzcgofmt.so",
            // Java（1.6.0，tools/native/java.c）：JDK 是项目级依赖，不进安装包；这五个都是同一个启动器，
            // 它按被叫的名字去跑这个项目的 JDK 里的对应工具（java、javac、jar、keytool、jshell）。
            "java" to "libzcjava.so",
            "javac" to "libzcjava.so",
            "jar" to "libzcjava.so",
            "keytool" to "libzcjava.so",
            "jshell" to "libzcjava.so",
            // git（1.6.2，tools/build-git.py）：本体是 libzcgit.so。git 按「自己被叫什么名字」办事——叫 git 是主程序，
            // 叫 git-upload-pack 这些就只干那一件事，所以后三个名字链到同一个文件；本地克隆、本地推送要靠它们。
            "git" to "libzcgit.so",
            "git-upload-pack" to "libzcgit.so",
            "git-receive-pack" to "libzcgit.so",
            "git-upload-archive" to "libzcgit.so",
            // 远端助手和 git 自带的脚本（1.6.2）：安卓不让直接执行以 #! 开头的脚本，所以这三个名字必须是 ELF 启动器
            // （libzcgitremote.so，按名字转给 node 或 bash，见 tools/native/gitremote.c）。
            "git-remote-https" to "libzcgitremote.so",
            "git-remote-http" to "libzcgitremote.so",
            "git-submodule" to "libzcgitremote.so",
            // CMake / CTest / Ninja（1.7.6）：和上面同一种摆法，程序本体都是 PIE ELF，按 jniLibs 规则改名成 lib*.so。
            // cmake、ctest 必须从 files/bin 启动（CMake 按 argv[0] 推出 <prefix>/bin 再找 share/cmake-4.5）。
            // ninja 入口是受控 wrapper（libzcninjawrap.so），真正 Ninja 仍是安装库目录里的 libzcninja.so。
            "cmake" to "libzccmake.so",
            "ctest" to "libzcctest.so",
            "ninja" to "libzcninjawrap.so",
            // 稳定编译器入口（1.7.6）：同一个 wrapper 按被叫的名字分派到 libzcgcc.so / libzcgpp.so，
            // 运行时读 files/gcc/current 稳定视图（原来 files/bin/gcc / g++ 仍由 GccToolchain 建）。
            "zc-gcc" to "libzcwrap.so",
            "zc-g++" to "libzcwrap.so",
            // 并行/内存预算入口（libzcodebuildenv.so）：直接输出 0/1/2，供 CMake 工具链、shell 函数和 Ninja wrapper 读取。
            "zcode-build-env" to "libzcodebuildenv.so",
            // 项目依赖目录助手（libzcprojectenv.so）：CMake 工具链用它校验项目根/桶/标记并准备
            // files/home/.zcode/projects/<hash>/cmake/{fetchcontent,cpm}。
            "zcode-project-env" to "libzcprojectenv.so",
        ).forEach { (name, lib) ->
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
        cleanShellWorkarounds(context)
    }

    /**
     * git 的脚本（1.6.2）：git 自己带的三个（子模块要用）和我们写的 https / http 远端助手。它们是引擎目录 git-core/ 里的
     * 脚本，不是安装库目录里的程序——脚本是「被读」的，放数据目录没关系。在 files/bin 里建裸名链接有两个用处：
     * git 找远端助手和 `git-子命令` 时会先看 GIT_EXEC_PATH、再看 PATH；脚本里那句 `. git-sh-setup` 只认 PATH。
     * 脚本的执行位由引擎启动时的 engine/git-tools.mjs 补（引擎目录里的文件解出来是只读的 0644）。
     * 老版本的引擎包没有 git-core/：那就什么都不建。
     */
    private fun linkGitTools(context: Context, engineDir: File) {
        val core = File(engineDir, "git-core")
        if (!core.isDirectory) return
        val bin = EnginePaths.binDir(context)
        var linked = 0
        // 这两个只是被 `. git-sh-setup` 这样「读进来」的，不执行，链接到脚本就行。
        for (name in listOf("git-sh-setup", "git-sh-i18n")) {
            val target = File(core, name)
            if (!target.isFile) {
                Log.w(TAG, "git-core/$name missing")
                continue
            }
            val link = File(bin, name)
            // 先看链接在不在、指得对不对。读一个不存在的链接会抛 ENOENT——那不代表出错，只是还没建过。
            val current = runCatching { Os.readlink(link.path) }.getOrNull()
            if (current == target.path) continue
            runCatching {
                link.delete()
                Os.symlink(target.path, link.path)
                linked++
            }.onFailure { Log.w(TAG, "linking $name failed", it) }
        }
        Log.i(TAG, "git scripts linked ($linked)")
    }

    /**
     * 清掉 1.3–1.3.5 留下的「命令路径预先登记」：`BASH_ENV` 指的 `~/.zcode/shell-env.sh`、`~/.bash_profile` 里带标记的那一段、
     * 两个「已加载」标记文件，以及最早的 `files/bin/bash-env.sh`。
     *
     * 那一套是为了绕开「bash 按 PATH 找命令时整个进程被杀」加的。当时把原因记成了「系统的调用过滤拦掉了 PATH 查找」，
     * 其实是当时自带的 bash（Alpine 的 musl 静态版）会调 439 号 `faccessat2`——1.3.6 到 1.5.7 靠打一处二进制补丁绕开；
     * 1.5.8 换成 Termux 为安卓编译的动态版（bionic 不走那个调用），补丁退役了。
     * 不需要任何登记。留着它们只会误导：尤其 `.bash_profile` 那一段——智能体的命令根本不在登录 shell 里跑
     * （上游先生成一份「快照」，每条命令是 `bash -c "source 快照; …"`，快照末尾的 `export PATH` 还会把登记冲掉）。
     *
     * 每次启动都跑一遍：只是读一个很小的文件，而且要照顾「从旧版本直接升上来」的用户。
     */
    private fun cleanShellWorkarounds(context: Context) {
        val home = EnginePaths.homeDir(context)
        runCatching {
            val profile = File(home, ".bash_profile")
            if (!profile.exists()) return@runCatching
            val lines = profile.readLines()
            val marker = "# zcode-android-shell-env"
            val start = lines.indexOfFirst { it.startsWith(marker) }
            if (start == -1) return@runCatching
            // 我们写进去的最多三行：标记、留下标记文件的那行、引用 shell-env.sh 的那行。只摘这几行，别的内容原样保留。
            var end = start
            for (prefix in listOf(": > \"\$HOME/.zcode/profile.loaded\"", "if [ -f \"")) {
                val next = end + 1
                if (next < lines.size && lines[next].startsWith(prefix)) end = next
            }
            val kept = (lines.take(start) + lines.drop(end + 1)).joinToString("\n").trimEnd()
            if (kept.isEmpty()) profile.delete() else profile.writeText(kept + "\n")
        }.onFailure { Log.w(TAG, "removing the old login shell block failed", it) }
        val zcodeDir = File(home, ".zcode")
        listOf(
            File(zcodeDir, "shell-env.sh"),
            File(zcodeDir, "shell-env.loaded"),
            File(zcodeDir, "profile.loaded"),
            File(EnginePaths.binDir(context), "bash-env.sh"),
        ).forEach { file ->
            runCatching { file.exists() && file.delete() }
                .onFailure { Log.w(TAG, "removing ${file.name} failed", it) }
                .onSuccess { if (it) Log.i(TAG, "removed ${file.name}") }
        }
    }
}

/**
 * 外部解压子进程（`bash -c 'xz -dc | tar ...'` 等）的进程级登记与取消（P0-7）：
 *  - 所有运行中的子进程登记在 [active]，[stopAll] 连同其管道子孙进程（xz / tar）一起杀掉并递增取消代次；
 *  - 拷贝输入与等待退出都分段检查取消代次 / 中断标记，因此阻塞中的解压能被立即中止；
 *  - 只管当前进程内由本对象拉起的进程，跨进程互不干扰。
 */
internal object ExternalExtractRunner {
    private const val SIGKILL = 9
    private val lock = Any()
    private val active = HashSet<Process>()
    private val cancelGeneration = java.util.concurrent.atomic.AtomicLong(0)

    /** 已采样到的子孙 PID（按 Process 实例记）：root bash 被并发 stopAll 先杀掉、孙进程被 reparent 后，回收线程仍按这份表核实它们退出。 */
    private val knownDescendants = java.util.concurrent.ConcurrentHashMap<Process, MutableSet<Int>>()

    private val isAndroidRuntime: Boolean by lazy {
        val vm = System.getProperty("java.vm.name").orEmpty()
        val runtime = System.getProperty("java.runtime.name").orEmpty()
        vm.contains("dalvik", ignoreCase = true) || runtime.contains("android", ignoreCase = true)
    }

    fun currentCancelGeneration(): Long = cancelGeneration.get()

    fun isCancelled(gen: Long): Boolean = cancelGeneration.get() != gen || Thread.currentThread().isInterrupted

    fun activeCount(): Int = synchronized(lock) { active.size }

    /** 取 PID：优先从公共基类 java.lang.Process 取 public `pid()`（避免 package-private ProcessImpl 访问检查），回退反射字段 `pid`。 */
    private fun pidOfProcess(p: Process): Int {
        runCatching {
            val m = Process::class.java.getMethod("pid")
            val v = m.invoke(p) as? Number
            if (v != null && v.toLong() in 1L..Int.MAX_VALUE.toLong()) return v.toInt()
        }
        var cls: Class<*>? = p.javaClass
        while (cls != null) {
            val c = cls
            val f = runCatching { c.getDeclaredField("pid") }.getOrNull()
            if (f != null) {
                runCatching {
                    f.isAccessible = true
                    val v = f.get(p) as? Number
                    if (v != null && v.toLong() in 1L..Int.MAX_VALUE.toLong()) return v.toInt()
                }
            }
            cls = c.superclass
        }
        return -1
    }

    /** 纯函数：按 (pid, ppid) 表 BFS 求 [rootPid] 的全部子孙（防环）。 */
    internal fun descendantsFromPairs(rootPid: Int, pairs: List<Pair<Int, Int>>): List<Int> {
        if (rootPid <= 0) return emptyList()
        val byParent = HashMap<Int, MutableList<Int>>()
        for ((pid, ppid) in pairs) {
            if (pid <= 0 || pid == ppid) continue
            byParent.getOrPut(ppid) { ArrayList() }.add(pid)
        }
        val out = ArrayList<Int>()
        val seen = HashSet<Int>()
        seen.add(rootPid)
        val queue = ArrayDeque<Int>()
        queue.add(rootPid)
        while (queue.isNotEmpty()) {
            val cur = queue.removeFirst()
            for (child in byParent[cur].orEmpty()) {
                if (seen.add(child)) {
                    out.add(child)
                    queue.add(child)
                }
            }
        }
        return out
    }

    private fun procStatLine(pid: Int): String? =
        runCatching { File("/proc/$pid/stat").readText(Charsets.UTF_8) }.getOrNull()

    private fun parseProcStat(line: String, expectedPid: Int): Triple<Int, Char, Int>? {
        val close = line.lastIndexOf(')')
        if (close < 0 || close + 2 >= line.length) return null
        val rest = line.substring(close + 1).trim().split(' ').filter { it.isNotEmpty() }
        if (rest.size < 2) return null
        val state = rest[0].firstOrNull() ?: return null
        val ppid = rest[1].toIntOrNull() ?: return null
        return Triple(expectedPid, state, ppid)
    }

    private fun descendantPids(rootPid: Int): List<Int> {
        if (rootPid <= 0) return emptyList()
        if (File("/proc").isDirectory) {
            val entries = runCatching { File("/proc").listFiles()?.toList() }.getOrNull() ?: return emptyList()
            val pairs = ArrayList<Pair<Int, Int>>(entries.size)
            for (entry in entries) {
                val pid = entry.name.toIntOrNull() ?: continue
                val stat = procStatLine(pid) ?: continue
                val parsed = parseProcStat(stat, pid) ?: continue
                pairs.add(parsed.first to parsed.third)
            }
            return descendantsFromPairs(rootPid, pairs)
        }
        // 非 Linux/Android（如宿主机 macOS JVM 单测）：用 ps 快照建 PPID 表。
        val pairs = runCatching {
            val p = ProcessBuilder("/bin/ps", "-axo", "pid=,ppid=").redirectErrorStream(true).start()
            val text = p.inputStream.readBytes().toString(Charsets.UTF_8)
            p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
            text.lineSequence().mapNotNull { line ->
                val parts = line.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
                if (parts.size < 2) null else {
                    val pid = parts[0].toIntOrNull()
                    val ppid = parts[1].toIntOrNull()
                    if (pid != null && ppid != null) pid to ppid else null
                }
            }.toList()
        }.getOrDefault(emptyList())
        return descendantsFromPairs(rootPid, pairs)
    }

    /** 进程是否仍在运行（zombie 已死不再写文件，不算运行中）。 */
    private fun isProcessRunning(pid: Int): Boolean {
        if (pid <= 0) return false
        if (File("/proc").isDirectory) {
            val line = procStatLine(pid) ?: return false
            val parsed = parseProcStat(line, pid) ?: return false
            return parsed.second != 'Z' && parsed.second != 'X' && parsed.second != 'x'
        }
        return runCatching {
            val p = ProcessBuilder("/bin/ps", "-o", "stat=", "-p", pid.toString()).redirectErrorStream(true).start()
            val out = p.inputStream.readBytes().toString(Charsets.UTF_8).trim()
            p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
            out.isNotEmpty() && !out.startsWith("Z") && !out.startsWith("X")
        }.getOrDefault(false)
    }

    private fun signalPids(pids: Collection<Int>, sig: Int) {
        val clean = pids.filter { it > 0 }.distinct()
        if (clean.isEmpty()) return
        if (isAndroidRuntime) {
            for (pid in clean) runCatching { android.system.Os.kill(pid, sig) }
            return
        }
        // 宿主机非 Android：分批一次 /bin/kill 同时给一批 PID 发信号（不逐个起进程）。
        for (batch in clean.chunked(128)) {
            runCatching {
                val cmd = ArrayList<String>(batch.size + 2)
                cmd.add("/bin/kill")
                cmd.add("-$sig")
                batch.forEach { cmd.add(it.toString()) }
                val killer = ProcessBuilder(cmd).redirectErrorStream(true).start()
                killer.inputStream.readBytes()
                killer.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
            }
        }
    }

    private fun closePipesQuietly(p: Process) {
        runCatching { p.outputStream.close() }
        runCatching { p.inputStream.close() }
        runCatching { p.errorStream.close() }
    }

    /** 非阻塞发信号杀整棵进程树（不 waitFor，供 stopAll 立即返回）：先采样子孙 PID 再连同 root 一起发 SIGKILL。 */
    private fun signalTreeKill(p: Process, remembered: MutableSet<Int>) {
        val rootPid = pidOfProcess(p)
        val desc = if (rootPid > 0) descendantPids(rootPid) else emptyList()
        remembered.addAll(desc)
        signalPids(remembered.toList() + listOfNotNull(rootPid.takeIf { it > 0 }), SIGKILL)
        runCatching { p.destroyForcibly() }
        closePipesQuietly(p)
    }

    /** 杀整棵树并在返回前回收直接子进程、确认已记录的子孙全部不再运行。容忍调用线程带中断标记。 */
    private fun abortAndReapTree(p: Process, remembered: MutableSet<Int>) {
        var interruptedHere = false
        try {
            signalTreeKill(p, remembered)
            val deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(5)
            while (true) {
                try {
                    if (p.waitFor(100, java.util.concurrent.TimeUnit.MILLISECONDS)) break
                } catch (_: InterruptedException) {
                    interruptedHere = true
                }
                if (System.nanoTime() > deadline) {
                    p.destroyForcibly()
                    runCatching { p.waitFor(1, java.util.concurrent.TimeUnit.SECONDS) }
                    break
                }
            }
            val quietDeadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(3)
            while (remembered.any { isProcessRunning(it) }) {
                if (System.nanoTime() > quietDeadline) {
                    signalPids(remembered.filter { isProcessRunning(it) }, SIGKILL)
                    break
                }
                try {
                    java.util.concurrent.CountDownLatch(1).await(10, java.util.concurrent.TimeUnit.MILLISECONDS)
                } catch (_: InterruptedException) {
                    interruptedHere = true
                }
            }
        } finally {
            closePipesQuietly(p)
            if (interruptedHere) Thread.currentThread().interrupt()
        }
    }

    fun stopAll() {
        cancelGeneration.incrementAndGet()
        val snapshot = synchronized(lock) { active.toList() }
        for (p in snapshot) {
            val remembered = knownDescendants.getOrPut(p) { java.util.concurrent.ConcurrentHashMap.newKeySet() }
            signalTreeKill(p, remembered)
        }
    }

    fun runTarXz(
        binDir: File,
        logFile: File,
        destDir: File,
        openInput: () -> java.io.InputStream,
        label: String,
        cancelGen: Long = currentCancelGeneration(),
        shouldAbort: () -> Boolean = { false },
        processFactory: (ProcessBuilder) -> Process = { pb -> pb.start() },
        onProcessStarted: ((Process) -> Unit)? = null,
        beforeChunk: (() -> Unit)? = null,
    ): Boolean {
        val command = listOf(File(binDir, "bash").path, "-c", "xz -dc | tar -xf - -C \"$1\"", "$label-extract", destDir.path)
        return runManagedProcess(
            command = command,
            envPath = "${binDir.path}:/system/bin:/system/xbin",
            logFile = logFile,
            openInput = openInput,
            cancelGen = cancelGen,
            shouldAbort = shouldAbort,
            processFactory = processFactory,
            onProcessStarted = onProcessStarted,
            beforeChunk = beforeChunk,
        )
    }

    fun runManagedProcess(
        command: List<String>,
        envPath: String?,
        logFile: File,
        openInput: (() -> java.io.InputStream)?,
        cancelGen: Long = currentCancelGeneration(),
        shouldAbort: () -> Boolean = { false },
        processFactory: (ProcessBuilder) -> Process = { pb -> pb.start() },
        onProcessStarted: ((Process) -> Unit)? = null,
        beforeChunk: (() -> Unit)? = null,
    ): Boolean {
        if (isCancelled(cancelGen) || shouldAbort()) return false
        val process = try {
            val pb = ProcessBuilder(command).redirectErrorStream(true)
            logFile.parentFile?.mkdirs()
            pb.redirectOutput(logFile)
            if (envPath != null) pb.environment()["PATH"] = envPath
            processFactory(pb)
        } catch (_: Throwable) {
            return false
        }
        val remembered: MutableSet<Int> = java.util.concurrent.ConcurrentHashMap.newKeySet()
        knownDescendants[process] = remembered

        var rejected = false
        synchronized(lock) {
            if (isCancelled(cancelGen) || shouldAbort()) rejected = true else active.add(process)
        }
        if (rejected) {
            try {
                abortAndReapTree(process, remembered)
            } finally {
                knownDescendants.remove(process)
            }
            return false
        }

        var interrupted = false
        try {
            onProcessStarted?.invoke(process)
            if (openInput != null) {
                val buf = ByteArray(64 * 1024)
                val copied = try {
                    var completed = false
                    openInput().use { input ->
                        process.outputStream.use { out ->
                            while (true) {
                                if (isCancelled(cancelGen) || shouldAbort()) return false
                                beforeChunk?.invoke()
                                val n = input.read(buf)
                                if (n < 0) {
                                    completed = true
                                    break
                                }
                                if (isCancelled(cancelGen) || shouldAbort()) return false
                                out.write(buf, 0, n)
                            }
                        }
                    }
                    completed
                } catch (_: InterruptedException) {
                    interrupted = true
                    false
                } catch (_: Throwable) {
                    false
                }
                if (!copied || isCancelled(cancelGen) || shouldAbort()) return false
            }
            val exitCode = try {
                var code = -1
                while (true) {
                    if (isCancelled(cancelGen) || shouldAbort()) return false
                    try {
                        if (process.waitFor(100, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                            code = process.exitValue()
                            break
                        }
                    } catch (_: InterruptedException) {
                        interrupted = true
                        return false
                    }
                }
                code
            } catch (_: InterruptedException) {
                interrupted = true
                -1
            }
            return exitCode == 0 && !isCancelled(cancelGen) && !shouldAbort() && !interrupted
        } finally {
            synchronized(lock) { active.remove(process) }
            try {
                // 正常退出时子孙已退出、process.isAlive=false，recheck 快速通过；取消/异常/中断时整棵树杀掉并回收完再返回。
                if (process.isAlive || remembered.any { isProcessRunning(it) } || interrupted) {
                    abortAndReapTree(process, remembered)
                } else {
                    closePipesQuietly(process)
                    runCatching { process.waitFor(1, java.util.concurrent.TimeUnit.SECONDS) }
                }
            } finally {
                knownDescendants.remove(process)
                if (interrupted) Thread.currentThread().interrupt()
            }
        }
    }
}
