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

    fun install(context: Context): File {
        val dir = installAssetZip(context, "engine", EnginePaths.engineRoot(context), "engine")
        linkTools(context)
        // 内置 Poppler（pdftotext / pdftoppm / pdfinfo）：数据解到 files/poppler/versions/<完整 sha256> 并设只读，
        // files/poppler/current 与 files/bin 三个入口全部走 ToolchainLinks.replace 原子切换（不进 linkTools、不删 siblings），
        // 失败回滚优先保留仍指向现存目标的旧链接，并仅清理指向已消失旧 nativeDir 的这三个死入口软链；真身三程序仍是 nativeLibraryDir 里的 libzcpdftotext.so / libzcpdftoppm.so / libzcpdfinfo.so。
        PopplerRuntimeInstaller.install(context)
        // git 自己带的脚本和我们的 https 远端助手（1.6.2）：链接指向引擎目录里的 git-core/。
        linkGitTools(context, dir)
        // 在手机上编安卓 App 的工具包（d8、apksigner 的 jar 等），见 BuildToolsInstaller。
        BuildToolsInstaller.install(context)
        // Go 工具链的标准库源码和工具链接，见 GoToolchain。安装包里没带 Go 时什么也不做。
        GoToolchain.install(context)
        // GCC 16.2.0 的数据树（assets/gcc/gcc-runtime.tar.xz → files/gcc/<版本>/）、files/gcc/current 和
        // files/bin 里的链接，见 GccToolchain。安装包里没带 GCC 时什么也不做；解压失败只记日志，不影响引擎启动。
        GccToolchain.install(context)
        // CMake 4.5 / CTest / Ninja 的资源（assets/cmake-runtime.zip → files/cmake/<版本>/）与稳定视图
        // files/share/cmake-4.5、files/share/zcode-cmake，见 CmakeToolchain。必须在 GCC 之后装：
        // 工具链文件依赖 files/gcc/current 和 files/bin/zc-gcc / zc-g++。
        CmakeToolchain.install(context)
        // 精简 GDB 的运行数据（assets/gdb/gdb-runtime.tar.xz → files/gdb/<版本>/），见 GdbToolchain。
        // 不建 files/bin/gdb：模型只能经引擎里的结构化 gdb_* 工具使用，拿不到 GDB 命令行。
        GdbToolchain.install(context)
        // protoc 的标准 .proto 库（assets/protoc-include.zip → files/protoc/<版本>/），见 ProtocInclude。
        // 安装包里没带 protoc 时什么也不做；解压失败只记日志，不影响引擎启动。
        ProtocInclude.install(context)
        // 外置工具 cc 编纯 C 库用的 glibc 2.31 / 2.41 头（引擎目录里的 glibc-include/*.tar.xz →
        // 同目录下 231/、241/），见 GlibcInclude。每套只解一次，失败只记日志，不影响引擎启动。
        GlibcInclude.install(context, dir)
        return dir
    }

    /**
     * 把 assets 里的一对文件（`[name].zip`、`[name].sha256`）解压到 [root]/<指纹的前 16 位>，每个版本只解一次；
     * 换了版本就把别的版本的目录删掉。解完留一个 `.installed` 标记。引擎包和「在手机上编安卓 App」的工具包都走这里。
     */
    internal fun installAssetZip(
        context: Context,
        name: String,
        root: File,
        label: String,
        deleteOld: Boolean = true,
    ): File {
        val version = context.assets.open("$name.sha256").bufferedReader().readText().trim().take(16)
        val dir = File(root, version)
        val marker = File(dir, ".installed")
        if (!marker.exists()) {
            Log.i(TAG, "installing $label $version")
            root.mkdirs()
            // 先解到版本目录，成功写好 .installed 之后才删旧版本（deleteOld=true 时）；失败时旧版本和稳定链接都还在。
            ToolchainLinks.deleteTree(dir)
            dir.mkdirs()
            try {
                ZipInputStream(context.assets.open("$name.zip").buffered()).use { zip ->
                    generateSequence { zip.nextEntry }.forEach { e ->
                        val out = File(dir, e.name).canonicalFile
                        val base = dir.canonicalPath.trimEnd(File.separatorChar)
                        require(out.path == base || out.path.startsWith(base + File.separator)) { "bad entry ${e.name}" }
                        if (e.isDirectory) out.mkdirs() else {
                            out.parentFile?.mkdirs()
                            out.outputStream().use { zip.copyTo(it) }
                        }
                    }
                }
                marker.writeText(version)
            } catch (error: Throwable) {
                ToolchainLinks.deleteTree(dir)
                throw error
            }
            if (deleteOld) {
                root.listFiles()?.filter { it.name != version }?.forEach { ToolchainLinks.deleteTree(it) }
            }
            Log.i(TAG, "$label $version installed")
        }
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
