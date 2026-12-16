package com.tangzhuo.zcode.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * 界面语言清单（安卓自有的设置：上游只有词条、没有切换项；放在「设置 → 外观」是用户定的）。定位是「加一种语言」：
 * 加语言 = 在这里登记一项 + 给 `tools/gen-strings.mjs` 补一张对应语言表，业务代码里不写语言分支。
 * [nativeName] 是该语言自己的写法，语言菜单里不随界面语言翻译。
 *
 * 放在 data 包、和界面主题（ThemeMode）、界面字体（FontMode）这些偏好并列：存它的 UiPrefs 和读它的文案入口（ui 包的 Zh）
 * 都在这里取，依赖方向始终是 ui → data。代价是这一个文件用到 Compose 的快照状态——全仓 1300 多处 `Zh.XXX` 的调用点
 * 没法一处一处去订阅，只有快照状态能做到「读它的地方语言一变就重组」。
 */
enum class AppLanguage(val tag: String, val nativeName: String) {
    ZH_CN("zh-CN", "中文简体"),
    EN_US("en-US", "English");

    companion object {
        /**
         * 进程级的「当前语言」，唯一的事实源：组合里读它的地方一变就整树重组；`notify/`、各 `*Logic.kt`
         * 这些非组合代码读的也是同一份。默认中文——老用户升级后什么都不变，纯 JVM 单测没有 Android
         * 上下文时也是它（现有 491 行中文断言零改全过）。启动时由 [UiPrefs] 把存的语言恢复进来。
         */
        var current: AppLanguage by mutableStateOf(ZH_CN)

        /** 按存下来的 tag 找语言；认不出的（坏数据、旧版本留下的）回落默认中文。 */
        fun fromTag(tag: String?): AppLanguage = entries.firstOrNull { it.tag == tag } ?: ZH_CN
    }
}
