package com.tangzhuo.zcode.ui.panel

import android.content.Context
import com.tangzhuo.zcode.data.AppLanguage
import java.io.InputStream

/**
 * 内置网页资产按界面语言取（1.6.9 加英文时定的）。中文是默认那一套，原样不动：`assets/viewer/`、`assets/terminal/`、
 * `assets/nas-guide.txt`。别的语言是「覆盖层」，只放带文案的手写文件：
 *  - 目录那一套放在同级的 `<目录>-<语言 tag>/` 里（如 `assets/viewer-en-US/`），文件名和中文那一份一样。页面地址不变，
 *    所以页面里的相对引用照旧能找到；覆盖层里没有的（pdf.js、第三方库，它们没有语言）接着读中文那一套的同一位置。
 *  - 根目录下的单个文件叫 `<名字>-<语言 tag>.<扩展名>`（如 `assets/nas-guide-en-US.txt`）。
 *
 * 这样新加一种语言只是再建一份覆盖层，这里不用改。英文那一份和中文的对应关系（代码一样、只换了文案、文件齐全）由
 * tools/test-assets-i18n.mjs 核对；选哪一套的纯逻辑在 [inDirectory]、[standalone]，单测见 LocalizedAssetsTest。
 */
internal object LocalizedAssets {

    /**
     * 目录那一套（`assets/viewer/`、`assets/terminal/`）：读其中的 [name]，按先后顺序返回该试的 asset 路径——
     * 先是当前语言的覆盖层，再是默认那一套。[name] 原样接在目录后面，不在这里加工。
     * 语言在调用的时候读（[AppLanguage.current]），WebView 每次来要文件都重新看一眼，所以切了语言之后下一次加载就是新语言。
     */
    fun inDirectory(base: String, name: String, language: AppLanguage = AppLanguage.current): List<String> =
        listOfNotNull(overlayDir(base, language)?.let { "$it/$name" }, "$base/$name")

    /** 根目录下的单个文件（`assets/nas-guide.txt`）：语言后缀加在扩展名前面，其余同 [inDirectory]。 */
    fun standalone(name: String, language: AppLanguage = AppLanguage.current): List<String> =
        listOfNotNull(overlayFile(name, language), name)

    /** 按顺序打开第一个读得到的；都读不到返回 null，由调用方当作「没有这个文件」。 */
    fun open(context: Context, candidates: List<String>): InputStream? =
        candidates.firstNotNullOfOrNull { runCatching { context.assets.open(it) }.getOrNull() }

    /** 当前语言的覆盖目录名。中文自己就是默认那一套，没有覆盖层。 */
    private fun overlayDir(base: String, language: AppLanguage): String? =
        if (language == AppLanguage.ZH_CN) null else "$base-${language.tag}"

    /** 当前语言的覆盖文件名（同上）；没有扩展名的直接把后缀接在后面。 */
    private fun overlayFile(name: String, language: AppLanguage): String? {
        if (language == AppLanguage.ZH_CN) return null
        val dot = name.lastIndexOf('.')
        return if (dot <= 0) "$name-${language.tag}" else "${name.substring(0, dot)}-${language.tag}${name.substring(dot)}"
    }
}
