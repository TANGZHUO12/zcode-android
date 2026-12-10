package com.tangzhuo.zcode.engine

import android.content.Context
import android.os.SystemClock
import android.util.Log

/** 引擎的运行统计。两个进程都要读写，所以用最普通的 SharedPreferences。这里没有任何用户可见的设置。 */
object EnginePrefs {
    private const val TAG = "EnginePrefs"
    private const val FILE = "engine"
    private const val KEY_JITLESS = "jitless"
    private const val KEY_ABNORMAL_EXITS = "abnormal_exits"
    private const val KEY_FILE_SCOPE = "file_access_scope"
    private const val KEY_BROWSER_CONTROL = "browser_control_enabled"
    private const val KEY_NATIVE_GUARD = "native_guard_enabled"
    private const val KEY_PYTHON_GUARD_MODE = "python_guard_mode"
    /**
     * `:python` 原生护栏的模式（见 [pythonGuardMode]）。1.6.4 起默认 "enforce"：Python 改成子进程执行、
     * 护栏在启动时预加载，拦得住带原生代码的库（SQLite、ssl、以后的 lxml）；只在记录模式跑过一轮且没有误伤。
     */
    private const val PYTHON_GUARD_MODE_DEFAULT = "enforce"
    private const val KEY_TERMINAL = "terminal_enabled"
    private const val KEY_TERMINAL_FONT = "terminal_font_family"
    private const val KEY_TERMINAL_FONT_SIZE = "terminal_font_size_px"
    /** 终端字号的默认值和范围（上游是写死的 13；手机上 14 更合适；范围比界面字号宽，终端要能放下更多字）。 */
    const val DEFAULT_TERMINAL_FONT_SIZE_PX = 14
    const val MIN_TERMINAL_FONT_SIZE_PX = 10
    const val MAX_TERMINAL_FONT_SIZE_PX = 32

    private const val BREAKER_COUNT = 2
    private const val BREAKER_WINDOW_MS = 10 * 60_000L

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /**
     * 兼容兜底（不是设置项，没有开关）：Node 没能稳定运行时给 V8 关掉即时编译（`--jitless`），
     * 用来绕开某些安卓版本上 JIT 引起的 SIGSEGV。更慢，WebAssembly 不可用。引擎连续异常退出后自动打开，
     * 之后每次启动都带着，直到用户清除 App 数据。
     */
    fun jitless(context: Context) = prefs(context).getBoolean(KEY_JITLESS, false)

    fun setJitless(context: Context, value: Boolean) = prefs(context).edit().putBoolean(KEY_JITLESS, value).apply()

    /**
     * 记录一次异常退出。短时间内连续 [BREAKER_COUNT] 次就自动打开兼容模式，返回 true。
     * 调用方只在 Node 没能稳定运行（不足稳定时长）时调用。
     */
    fun recordAbnormalExit(context: Context): Boolean {
        val p = prefs(context)
        val now = SystemClock.elapsedRealtime()
        val recent = p.getString(KEY_ABNORMAL_EXITS, "").orEmpty().split(',').mapNotNull { it.toLongOrNull() }
            .filter { now - it < BREAKER_WINDOW_MS } + now
        p.edit().putString(KEY_ABNORMAL_EXITS, recent.joinToString(",")).apply()
        if (recent.size < BREAKER_COUNT || jitless(context)) return false
        setJitless(context, true)
        Log.w(TAG, "jitless mode enabled automatically after ${recent.size} abnormal exits")
        return true
    }

    fun clearAbnormalExits(context: Context) = prefs(context).edit().remove(KEY_ABNORMAL_EXITS).apply()

    /**
     * 文件访问范围（`docs/01` 第 41 条）：给了「所有文件访问」之后，ZCode 在工作区之外还能碰哪些文件。
     * [Downloads] 由引擎里的护栏（engine/file-guard.cjs）在每个智能体进程里强制执行；[Storage] 不装护栏。
     */
    fun fileAccessScope(context: Context): FileAccessScope = FileAccessScope.fromKey(prefs(context).getString(KEY_FILE_SCOPE, null))

    /**
     * 「设置 → 浏览器控制 → 开启内置浏览器控制」（`docs/01` 第 41、42 条）。引擎启动时读它决定要不要把浏览器工具登记成启用。
     * 默认开（1.4.1 起，之前默认关）：内置的 zcode-browser 技能要靠这些工具才有效，用户要的是「内置技能默认都能用」。
     * 没碰过这个开关的用户升级后自动打开；手动关过的，偏好里存着 false，不受影响。
     */
    fun browserControlEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_BROWSER_CONTROL, true)

    fun setBrowserControlEnabled(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean(KEY_BROWSER_CONTROL, value).commit()
    }

    /**
     * 终端（用户 2026-12-08 定）：设置里「钩子」后面的一项。默认**关**；进页面先自查这台手机能不能开终端
     * （真的开一个伪终端跑一条命令），不行时开关是灰的。开着时项目页才有第四个标签。
     */
    fun terminalEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_TERMINAL, false)

    fun setTerminalEnabled(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean(KEY_TERMINAL, value).commit()
    }

    /** 终端的字体（终端字体输入框，对应上游 terminalFontFamily；空 = 系统等宽字体）。 */
    fun terminalFont(context: Context): String = prefs(context).getString(KEY_TERMINAL_FONT, "").orEmpty()

    fun setTerminalFont(context: Context, value: String) {
        prefs(context).edit().putString(KEY_TERMINAL_FONT, value.trim()).apply()
    }

    fun terminalFontSize(context: Context): Int = prefs(context).getInt(KEY_TERMINAL_FONT_SIZE, DEFAULT_TERMINAL_FONT_SIZE_PX)
        .coerceIn(MIN_TERMINAL_FONT_SIZE_PX, MAX_TERMINAL_FONT_SIZE_PX)

    fun setTerminalFontSize(context: Context, value: Int) {
        prefs(context).edit().putInt(KEY_TERMINAL_FONT_SIZE, value.coerceIn(MIN_TERMINAL_FONT_SIZE_PX, MAX_TERMINAL_FONT_SIZE_PX)).apply()
    }

    /**
     * 「设置 → 权限 → 命令行增强保护」（1.5.8，用户：「护栏是红线……可以再加一层护栏」）。引擎启动时读它：
     * 开着，模型跑的命令和它们起的子进程外面就再套一层原生护栏（tools/native/guard.c）；关了只剩引擎原有的那一层。
     * 默认开。引擎启动时定下，所以换了要重启引擎。留着这个开关是为了万一：哪台手机上这一层出了问题，用户能自己关掉。
     */
    fun nativeGuardEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_NATIVE_GUARD, true)

    /** 同步写：另一个进程（引擎）启动时马上要读到新的值。 */
    fun setNativeGuardEnabled(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean(KEY_NATIVE_GUARD, value).commit()
    }

    /**
     * `:python` 进程原生护栏的模式（1.6.1），跟着上面的「命令行增强保护」走：关着不装；开着按这里来。
     * 这一版默认 observe（只记录、不拦）：先让它在真机上跑一轮，确认 numpy / pandas / Pillow / matplotlib /
     * openpyxl 这些带原生扩展的包都没被误伤，下一版再把 [PYTHON_GUARD_MODE_DEFAULT] 改成 "enforce"
     * （照 1.5.8 把原生护栏挂到模型命令上之前的做法）。没有界面开关：测完直接改默认值。
     */
    fun pythonGuardMode(context: Context): String =
        prefs(context).getString(KEY_PYTHON_GUARD_MODE, PYTHON_GUARD_MODE_DEFAULT) ?: PYTHON_GUARD_MODE_DEFAULT

    /** 同步写：另一个进程（引擎）启动时马上要读到新的值。 */
    fun setFileAccessScope(context: Context, scope: FileAccessScope) {
        prefs(context).edit().putString(KEY_FILE_SCOPE, scope.key).commit()
    }
}

/** ZCode 在工作区之外能碰哪些文件。默认是范围小的那一档（用户 2026-12-04 定）。 */
enum class FileAccessScope(val key: String) {
    /** 只能读写工作区和 Download 文件夹。 */
    Downloads("downloads"),

    /** 整个存储都能读写。 */
    Storage("storage");

    companion object {
        fun fromKey(key: String?): FileAccessScope = entries.firstOrNull { it.key == key } ?: Downloads
    }
}
