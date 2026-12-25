package com.tangzhuo.zcode.engine

import android.content.Context
import android.net.ConnectivityManager
import android.net.Uri
import android.system.Os
import android.system.OsConstants
import android.util.Base64
import android.util.Log
import com.tangzhuo.zcode.data.NasPrefs
import com.tangzhuo.zcode.data.ProjectCaches
import com.tangzhuo.zcode.data.UiPrefs
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate

/**
 * `node::Start` 之前，在这里组装 :engine 进程的环境变量和 argv。做法沿用 DSH-Android 的 EngineRuntimeEnv：
 *
 * 从 zygote 派生的 App 进程带 AT_SECURE=1，Node 会因此忽略 NODE_OPTIONS、TMPDIR、NODE_COMPILE_CACHE、
 * NODE_EXTRA_CA_CERTS（process.env 里仍然看得到）。所以：NODE_OPTIONS 里的开关同时放进 argv；
 * 其余几项由预载脚本 android-env.cjs 从 process.env 恢复。
 */
object EngineEnv {
    private const val TAG = "EngineEnv"

    /** V8 不做即时编译：绕开 Android 16 上 JIT 引起的 SIGSEGV。更慢，WebAssembly 不可用。 */
    const val JITLESS = "--jitless"

    /**
     * 引擎主进程（服务端）的 V8 堆上限是设备内存的这个百分比（用户 2026-12-07 定；之前写死 1536MB，是按 12GB 的方屏机定的，
     * 换到内存小的手机上不合适）。这是上限不是实际占用；子进程（智能体）不继承它。算法见 [heapMbFor]。
     */
    private const val HEAP_PERCENT = 15
    private const val HEAP_MIN_MB = 512
    private const val MB = 1024L * 1024L

    /** 设备总内存是多少字节，引擎的堆上限就是多少 MB：内存的 15%，最少 512MB（再低 Node 自己都跑不顺）。 */
    fun heapMbFor(totalRamBytes: Long): Int = (totalRamBytes / MB * HEAP_PERCENT / 100).toInt().coerceAtLeast(HEAP_MIN_MB)

    /**
     * Happy-eyeballs 每个地址的尝试超时。Node 默认 250ms，在到境外 CDN 的高延迟链路上会把前几个地址
     * 都判成失败，然后全部超时压在最后一个地址上；1.5 秒足够完成一次慢往返（来自 DSH-Android）。
     */
    private val RUNTIME_NODE_OPTIONS = listOf("--network-family-autoselection-attempt-timeout=1500")

    /** 完整的 Node argv（不含 argv[0]，libdshengine 会补上 "node"）。 */
    fun nodeArgv(engineDir: File, jitless: Boolean, proxyApplied: Boolean, heapMb: Int): List<String> {
        val options = nodeOptions(jitless, heapMb)
        val proxyFlag = if (proxyApplied) listOf("--use-env-proxy") else emptyList()
        val preload = File(engineDir, "android-env.cjs").path
        return options + proxyFlag + listOf("--require", preload, File(engineDir, "main.mjs").path)
    }

    /**
     * 把 CLI 设置页的管理令牌交给引擎：写在秘密目录的 files/run/private/cli-admin-token（0600），
     * 引擎启动时读一次并立刻删除。不走环境变量——环境变量会一直留在 /proc/<引擎进程>/environ 里
     * （unsetenv 抹不掉），模型可能读到。令牌为空就不写，并删掉可能残留的旧文件。
     */
    fun writeCliAdminToken(context: Context, token: String) {
        writePrivateHandoff(EnginePaths.cliAdminTokenFile(context), token.trim(), "CLI admin token")
    }

    /** NAS 配对状态含 token，必须走与 CLI 管理令牌相同的秘密文件通道，不能进环境变量。 */
    fun writeNasStartupState(context: Context, state: String) {
        writePrivateHandoff(EnginePaths.nasStartupFile(context), state, "NAS startup state")
    }

    private fun writePrivateHandoff(file: File, value: String, label: String) {
        val tmp = File(file.parentFile, "${file.name}.tmp")
        if (value.isEmpty()) {
            runCatching {
                file.delete()
                tmp.delete()
            }.onFailure { Log.w(TAG, "cannot remove the $label handoff file", it) }
            return
        }
        runCatching {
            val dir = file.parentFile ?: error("no parent directory for ${file.path}")
            check(dir.isDirectory || dir.mkdirs()) { "cannot create ${dir.path}" }
            // 目录收紧到 0700（只有本 App 的 UID 能进）；文件用 0600 创建，先写临时文件再原子改名。
            runCatching { Os.chmod(dir.path, OsConstants.S_IRWXU) }
            tmp.delete()
            val fd = Os.open(
                tmp.path,
                OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_TRUNC,
                OsConstants.S_IRUSR or OsConstants.S_IWUSR,
            )
            FileOutputStream(fd).use { out -> out.write(value.toByteArray(Charsets.UTF_8)) }
            check(tmp.renameTo(file)) { "cannot rename ${tmp.path} to ${file.path}" }
        }.onFailure {
            Log.w(TAG, "cannot write the $label handoff file", it)
            // 写不成宁可没有状态，也不能让引擎读到上一次的旧钥匙或旧开关。
            runCatching { file.delete() }
            runCatching { tmp.delete() }
        }
    }

    /** 设置环境变量；返回是否给引擎配置了系统代理（调用方据此决定 argv 里要不要加 `--use-env-proxy`）。 */
    fun apply(context: Context, engineDir: File, jitless: Boolean, heapMb: Int): Boolean {
        val vars = LinkedHashMap<String, String>()
        val home = EnginePaths.homeDir(context).apply { mkdirs() }
        val tmp = EnginePaths.tmpDir(context).apply { mkdirs() }
        EnginePaths.statusFile(context).parentFile?.mkdirs()

        vars["HOME"] = home.path
        vars["TMPDIR"] = tmp.path
        // files/bin 里有 node、rg、bash 的符号链接；/system/bin 里有 sh、toybox 的常用命令。
        // 先 App 自己带的（node、rg、bash），再用系统自带的工具（/system/bin 里的 toybox 两百来个命令、awk、unzip）。
        // 不要把 BusyBox 的链接放进这里：它在本机上一执行具体的工具就被杀，还会把后面同名的好命令遮住。
        vars["PATH"] = "${EnginePaths.binDir(context).path}:/system/bin:/system/xbin"
        // 自带的 bash 1.5.8 起是 Termux 为安卓编译的动态版（tools/fetch-build-tools.py）：原来的 Alpine 静态版按 PATH 找命令时会调
        // faccessat2、被系统直接杀掉，要靠打一处二进制补丁才能用，而且它自己做的重定向文件护栏接不到。
        // 找得到 bash 时 ZCode 走和桌面版一样的完整 bash 模式；找不到时会退回写死的 /bin/sh —— 安卓上不存在，智能体就无法执行命令。
        vars["SHELL"] = File(EnginePaths.binDir(context), "bash").path
        // 「在这台手机上编安卓 App」的工具。模型那边的 aapt2/javac/d8/apksigner/zc 函数最后都落到 cli.mjs：
        // jar 在 files/build-tools/<版本>（只读）；系统 Java 运行时的缓存要放在 App 自己可写的目录里；
        // 签名密钥由引擎启动时生成在 files/signing（护栏里的进程写不进去，见 engine/build-tools.mjs）。
        vars["ZCODE_BUILD_TOOLS_DIR"] = BuildToolsInstaller.dir(context).path
        vars["ZCODE_BUILD_TOOLS_CLI"] = File(engineDir, "build-tools/cli.mjs").path
        vars["ZCODE_ART_CACHE_DIR"] = File(context.cacheDir, "build-tools-art").apply { mkdirs() }.path
        vars["ZCODE_SIGNING_DIR"] = EnginePaths.signingDir(context).path
        vars["ZCODE_INSTALL_STATUS_FILE"] = EnginePaths.installStatusFile(context).path
        // 写 Word / PPT 用的两个库（docx、pptxgenjs，1.5.9；tools/build-office-bundles.mjs 打成 CommonJS 的包）。做成 node_modules 的结构
        // 放在引擎目录里，再用 NODE_PATH 告诉 Node：模型写的脚本里直接 require("docx") 就行，不用装任何包。
        // 项目自己的 node_modules 里如果有同名的包，Node 先用项目里的，这里的只做兜底。只在目录存在时才设（老引擎包没有）。
        File(engineDir, "vendor/office/node_modules").takeIf { it.isDirectory }?.let { vars["NODE_PATH"] = it.path }
        // Go 工具链（1.5.9，见 GoToolchain；安装包里没带 Go 时这一段什么也不设）。
        // - 缓存（下载的依赖、编译的中间结果）是**项目级**的（用户 2026-12-08 定：所有工具一致）：模型命令里的 go 函数
        //   （engine/go-tools.mjs）按当前项目把 GOPATH、GOCACHE 指到 ~/.zcode/projects/<名字>/go 下面，清理在「设置 → 项目管理」。
        //   这里设的是兜底值：不经那个函数直接调用 go 时（比如脚本里）用，放在一个不属于任何项目的「默认」桶里，
        //   「项目管理」会把它一并列出来。-modcacherw 让下载来的依赖保持可写，不然清理时删不掉。
        // - GOTOOLCHAIN=local：只认这一份工具链。不设的话 go 会按项目 go.mod 的要求去下载别的版本，而下载来的程序在数据目录里，执行不了。
        // - CGO_ENABLED=0：手机上没有能给 Go 用的 C 编译器，不支持 cgo。
        // - ZONEINFO：Go 程序不从系统读时区，不给它这个就一律当 UTC（编出来的程序和 go 命令都受影响）。
        // - GOPROXY 用国内镜像；想换的用户自己 go env -w 就行（那个配置文件在 HOME 下，模型写得进去）。
        if (GoToolchain.shipped(context)) {
            // 解压和建链接在 EngineInstaller.install 里已经做过（它先于这里运行），这里只是取 GOROOT 的位置。
            val goroot = GoToolchain.home(context)
            val fallbackGo = File(File(ProjectCaches.root(context), ProjectCaches.DEFAULT), "go")
            vars["GOROOT"] = goroot.path
            vars["GOPATH"] = fallbackGo.path
            vars["GOCACHE"] = File(fallbackGo, "build").apply { mkdirs() }.path
            vars["GOTMPDIR"] = tmp.path
            vars["GOTOOLCHAIN"] = "local"
            vars["GOFLAGS"] = "-mod=mod -modcacherw"
            vars["GOPROXY"] = "https://goproxy.cn,direct"
            vars["CGO_ENABLED"] = "0"
            vars["ZONEINFO"] = File(goroot, "lib/time/zoneinfo.zip").path
        }
        val nativeDir = context.applicationInfo.nativeLibraryDir
        // node 启动器：引擎的子进程（智能体、插件宿主、MCP）用它执行 Node。
        vars["ZCODE_NODE_BIN"] = File(nativeDir, "libdshnode.so").path
        vars["ZCODE_NATIVE_DIR"] = nativeDir
        // protoc（1.7.x）：模型命令里的 protoc 函数（engine/protoc-tools.mjs）自己会算标准库目录；
        // 独立脚本、cargo 的构建脚本（build.rs）里拿不到 shell 函数，所以这里也把程序路径和标准库目录放进环境变量。
        if (ProtocInclude.shipped(context)) {
            vars["ZCODE_PROTOC"] = File(nativeDir, "libprotocbin.so").path
            ProtocInclude.includeDir(context)?.let { vars["ZCODE_PROTOC_INCLUDE"] = it.path }
        }
        // esbuild：Vite、vitest 这些前端工具要用它。JS 层由模型用 pnpm 装（闸门把版本钉在 0.28.2，见 engine/npm/pnpmfile.cjs），
        // 程序由 App 自带（tools/fetch-esbuild.mjs 取的，以 libesbuild.so 打进原生库目录，和自带的 bash 同一个办法——
        // App 不能运行数据目录里的程序）。esbuild 的 JS 包启动时先看这个变量，有就直接用。放在环境变量里、不放进 pnpm 的封装里：
        // vite build、开发服务器是模型直接用 node 起的，不经过封装；放进环境变量，所有子进程都继承得到。
        vars["ESBUILD_BINARY_PATH"] = File(nativeDir, "libesbuild.so").path
        vars["ZCODE_ENGINE_DIR"] = engineDir.path
        // 1.7.4：引擎状态和 access-token 在 files/run/private（秘密目录）。入口 main.mjs 读到这个路径后，
        // 会把给子进程的 ZCODE_STATUS_FILE 换成只含 browserBridge 的 files/run/cli-status.json（build-tools/cli.mjs 要读）。
        vars["ZCODE_STATUS_FILE"] = EnginePaths.statusFile(context).path
        // git（1.6.2）：GIT_EXEC_PATH 是 git 找它自己的脚本和远端助手的地方（我们写的 https 助手、它自带的 git-submodule
        // 都在引擎目录的 git-core/ 里）；GIT_TEMPLATE_DIR 是 git init 用的模板——不给的话它去编进去的路径找，找不到就只警告一句、
        // 而且 .git/hooks/ 这个目录都不会建。两个路径都随引擎版本变，所以每次启动在这里给。
        // git 本体在 PATH 上（files/bin/git，EngineInstaller 建的链接）。证书不用给：https 走 Node，用的是 Node 自己的证书。
        // GIT_EXEC_PATH 指 files/bin：git 在那里找远端助手和 git-子命令，而那几个名字是安装库目录里的 ELF 启动器
        // （安卓不让直接执行 #! 脚本，scripts 在数据目录，execve 会被拒）。git-sh-setup 这类被 `. ` 读进来的脚本也在那里。
        vars["GIT_EXEC_PATH"] = EnginePaths.binDir(context).path
        vars["GIT_TEMPLATE_DIR"] = File(engineDir, "git-core/templates").path
        // git 的启动器（libzcgitremote.so）转交时用的 bash。
        vars["ZCODE_BASH"] = File(EnginePaths.binDir(context), "bash").path
        // 缓存探针：files/home/.zcode/cache-debug.flag 存在时打开（排「为什么缓存命中率掉了」用，正式包也能开）。
        // 打开后智能体每轮把工具集指纹记进日志，变了才记一行；不开不产生任何日志。
        if (File(home, ".zcode/cache-debug.flag").exists()) vars["ZCODE_CACHE_DEBUG"] = "1"
        // 智能体进程空闲回收的时限（补丁 0003 的默认 30 分钟）在这里可以被一个调试文件覆盖：
        // 可调试的包（诊断包）上，files/run/agent-idle-ms 里写一个毫秒数就按它来。只给验证「有人在看就不回收」用，
        // 正式包的 applicationInfo.flags 里没有 FLAG_DEBUGGABLE，读不到也不认，行为固定 30 分钟。
        val debuggable = (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggable) {
            runCatching { File(context.filesDir, "run/agent-idle-ms").readText().trim().toLong() }
                .getOrNull()?.takeIf { it in 5_000L..30L * 60_000L }
                ?.let { vars["ZCODE_AGENT_IDLE_TIMEOUT_MS"] = it.toString() }
        }
        // 文件访问范围：预载脚本据此把护栏（engine/file-guard.cjs）装进每个智能体进程。范围在引擎启动时定下，
        // 所以换范围要重启引擎。
        vars["ZCODE_P26_FILE_SCOPE"] = EnginePrefs.fileAccessScope(context).key
        vars["ZCODE_P26_APP_DIR"] = context.applicationInfo.dataDir
        // NAS 只传一个非秘密的启动基线；地址、token 和期望 MCP 配置走秘密目录的一次性文件。
        vars["ZCODE_NAS_ACTIVE"] = if (runCatching { NasPrefs(context).let { it.paired && it.enabled } }.getOrDefault(false)) "1" else "0"
        // CLI 设置页的管理令牌（1.6.7）：不再放进环境变量（会留在 /proc/<引擎进程>/environ 里，unsetenv 抹不掉），
        // 由 EngineService 写进秘密目录的临时文件、引擎启动时读一次即删（见 writeCliAdminToken）。
        // 这里只做防御性清理：万一别处还塞了这个变量，别让它带进 Node。
        runCatching { Os.unsetenv("ZCODE_CLI_ADMIN_TOKEN") }
        // 内置浏览器控制的开关：引擎启动时据此把浏览器工具登记成启用或停用（engine/browser-bridge.mjs）。
        vars["ZCODE_P26_BROWSER_ENABLED"] = if (EnginePrefs.browserControlEnabled(context)) "1" else "0"
        // 界面语言（1.6.9，「设置 → 外观 → 界面语言」）：引擎里回给设置页的文案（CLI 的安装进度和报错、无线调试的提示）按它取
        // （engine/i18n）。和上面几项一样只在引擎启动时读一次，所以切了语言要重启引擎。值是界面偏好 UiPrefs（文件 zcode-ui）里
        // 存的那种；引擎进程每次都是新起的，这里读到的是最新存的。读不到就不设，引擎一律中文——语言不该让引擎起不来。
        runCatching { UiPrefs(context).language.value.tag }.getOrNull()?.let { vars["ZCODE_APP_LANG"] = it }
        // 对外无线调试（1.6.5）：状态目录（本机钥匙和配对记录）在 App 私有目录里，由三道护栏当受保护目录管（files/adbw）：
        // 钥匙等于那台设备的调试权限，模型不能读、不能改、不能删。工具一直在、在引擎进程里跑，配没配对设备每次调用时才看，
        // 所以这里**没有开关**（用户 2026-12-11 定：配一次以后一直用）。私钥加密用的系统密钥库通道
        // （ZCODE_ADBW_KEYVAULT）由 EngineService 起好通道之后自己设。
        vars["ZCODE_ADBW_HOME"] = File(context.filesDir, "adbw").apply { mkdirs() }.path
        // 原生护栏（1.5.8）：模型跑的命令、它们起的子进程、编出来的 C 程序外面再套一层（tools/native/guard.c）。
        // 引擎护栏（engine/file-guard.cjs）起子进程时读到它，把护栏库放进子进程的环境。启动时定下，改了要重启引擎。
        vars["ZCODE_NATIVE_GUARD"] = if (EnginePrefs.nativeGuardEnabled(context)) "1" else "0"
        // 原生护栏「只记录一轮」（1.6.6，诊断包才认）：files/run/guard-observe.flag 存在时，护栏在模型的命令、它们起的子进程、
        // Python 里都只记录不拦。改完护栏先这样跑一轮常用负载，看拦截记录里有没有不该拦的，再删掉标记重启、切回真拦。
        // 正式包不可调试，读不到也不认，行为固定真拦。
        if (debuggable && File(context.filesDir, "run/guard-observe.flag").isFile) vars["ZCODE_GUARD_MODE"] = "observe"
        // 终端（1.5.8）：开关、字体、字号。引擎按开关决定终端网关开不开终端；字体和字号由界面注入终端页，这里只是让
        // 引擎那一侧也知道（探针、以后可能给模型看的说明）。
        vars["ZCODE_TERMINAL_ENABLED"] = if (EnginePrefs.terminalEnabled(context)) "1" else "0"
        EnginePrefs.terminalFont(context).takeIf { it.isNotEmpty() }?.let { vars["ZCODE_TERMINAL_FONT"] = it }
        vars["ZCODE_TERMINAL_FONT_SIZE"] = EnginePrefs.terminalFontSize(context).toString()
        // 引擎版本（engine-version.txt 由打包脚本生成），只用于日志和关于页。
        runCatching { context.assets.open("engine-version.txt").bufferedReader().readLine() }
            .getOrNull()?.trim()?.takeIf { it.isNotEmpty() }?.let {
                vars["ZCODE_P26_ENGINE_VERSION"] = it
                vars["ZCODE_P26_ZCODE_VERSION"] = it.removePrefix("zcode ").trim()
            }
        CaBundle.export(context)?.let { vars["NODE_EXTRA_CA_CERTS"] = it.path }
        vars["NODE_COMPILE_CACHE"] = File(context.cacheDir, "node-compile-cache").apply { mkdirs() }.path

        val proxy = systemProxy(context)
        Log.i(TAG, proxy?.let { "engine proxy ${it.first}:${it.second}" } ?: "no engine proxy")
        var proxyApplied = false
        if (proxy != null) {
            val (host, port) = proxy
            val address = "http://$host:$port"
            // 回环地址永远直连。
            val noProxy = "127.0.0.1,localhost"
            vars["HTTP_PROXY"] = address
            vars["HTTPS_PROXY"] = address
            vars["http_proxy"] = address
            vars["https_proxy"] = address
            vars["NO_PROXY"] = noProxy
            vars["no_proxy"] = noProxy
            vars["NODE_USE_ENV_PROXY"] = "1"
            proxyApplied = true
        } else {
            listOf("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY")
                .forEach { runCatching { Os.unsetenv(it) } }
        }

        vars["NODE_OPTIONS"] = nodeOptions(jitless, heapMb).joinToString(" ")

        vars.forEach { (k, v) -> Os.setenv(k, v, true) }
        return proxyApplied
    }

    /** 给 Node 的启动选项。argv 和 NODE_OPTIONS 里是同一串（原因见文件头）。 */
    private fun nodeOptions(jitless: Boolean, heapMb: Int): List<String> =
        RUNTIME_NODE_OPTIONS + "--max-old-space-size=$heapMb" + if (jitless) listOf(JITLESS) else emptyList()

    /** Android 为当前网络设置的代理（Wi-Fi 代理、全局代理、VPN 的代理模式）；PAC 没法处理，当作没有。 */
    private fun systemProxy(context: Context): Pair<String, Int>? = runCatching {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val info = cm?.defaultProxy
        if (info != null && info.pacFileUrl != null && info.pacFileUrl != Uri.EMPTY) return null
        if (info != null && !info.host.isNullOrBlank() && info.port > 0) return info.host to info.port
        val host = System.getProperty("https.proxyHost")?.takeIf { it.isNotBlank() }
            ?: System.getProperty("http.proxyHost")?.takeIf { it.isNotBlank() } ?: return null
        val port = (System.getProperty("https.proxyPort") ?: System.getProperty("http.proxyPort"))?.toIntOrNull() ?: 80
        host to port
    }.onFailure { Log.w(TAG, "reading the system proxy failed; the engine connects directly", it) }.getOrNull()

    /**
     * 把系统证书库 `AndroidCAStore`（系统 CA 减去用户停用的，加上用户自己装的）导出成 PEM，
     * 供 NODE_EXTRA_CA_CERTS 使用。证书摘要没变就不重写。做法与 DSH-Android 相同。
     */
    private object CaBundle {
        fun export(context: Context): File? = runCatching {
            val ks = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
            val certs = ks.aliases().toList().sorted().mapNotNull { a -> (ks.getCertificate(a) as? X509Certificate)?.let { a to it } }
            if (certs.isEmpty()) return null
            val md = MessageDigest.getInstance("SHA-256")
            certs.forEach { (alias, c) -> md.update(alias.toByteArray()); md.update(c.encoded) }
            val digest = md.digest().joinToString("") { "%02x".format(it) }
            val dir = EnginePaths.certsDir(context).apply { mkdirs() }
            val pem = File(dir, "android-ca.pem")
            val stamp = File(dir, "android-ca.sha256")
            if (pem.exists() && stamp.takeIf { it.exists() }?.readText()?.trim() == digest) return pem
            val tmp = File(dir, "android-ca.pem.tmp")
            tmp.bufferedWriter().use { w ->
                certs.forEach { (alias, c) ->
                    w.write("# $alias\n-----BEGIN CERTIFICATE-----\n")
                    w.write(Base64.encodeToString(c.encoded, Base64.NO_WRAP).chunked(64).joinToString("\n"))
                    w.write("\n-----END CERTIFICATE-----\n")
                }
            }
            check(tmp.renameTo(pem)) { "rename failed" }
            stamp.writeText(digest)
            Log.i(TAG, "exported ${certs.size} CA certificates")
            pem
        }.onFailure { Log.w(TAG, "CA export failed; Node uses its bundled roots only", it) }.getOrNull()
    }
}
