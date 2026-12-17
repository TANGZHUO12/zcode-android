package com.tangzhuo.zcode.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 启动时的登录守卫：要不要把用户拦在登录页上。照上游 `root/useProviderAvailabilityLoginEntryGuard.ts`：
 * 判定是「还没有服务商区域，或者没登录又没有可用的模型」（[shouldRequire]），而且**用户过过登录页之后就不会再自己弹回来**——
 * 过登录页的动作是「暂时跳过」、存好 API Key、登录成功；之后只有账号从登录着变成没登录（登出了）才重新按判定来。
 * 上游是把「登录页为什么开着」记成状态，只在启动和这几个动作处改。
 *
 * 1.7.1 之前安卓版没有「过过」这一说，界面每次重组都按当前状态重新判（`MainActivity` 里现算）。全新安装的用户点
 * 「暂时跳过」：服务端那头其实写成功了（服务商区域记下了），可判定依旧是「没登录又没有可用模型 → 要登录」，
 * 登录页关不掉，看起来像按钮没反应。
 */
class StartupLoginGuard {
    private val _required = MutableStateFlow(false)

    /** 现在要不要先过登录页。 */
    val required: StateFlow<Boolean> = _required.asStateFlow()

    /** 这次启动里用户已经过过登录页（跳过、存好 API Key、登录成功）。 */
    private var passed = false

    /** 上一次判定时是不是登录着：用来认出「登出了」。 */
    private var wasSignedIn = false

    /**
     * 登录态、设置、模型目录有变化时调（AppModel 里）。没过登录页之前按上游的判定现算——登录态、模型目录后到了会跟着变，
     * 和以前一样；过了一次就一直是 false。
     */
    fun check(signedIn: Boolean, hasUsableModel: Boolean, providerFamilyDomain: String?): Boolean {
        if (signedIn) {
            // 登录着就等于过了登录页。
            passed = true
        } else if (wasSignedIn) {
            // 从登录着变成没登录：登出了（上游 logout-provider-required），重新按判定来。
            passed = false
        }
        wasSignedIn = signedIn
        _required.value = !passed && shouldRequire(signedIn, hasUsableModel, providerFamilyDomain)
        return _required.value
    }

    /** 用户过了登录页（跳过、存好 API Key、登录成功）：这次不再拦。 */
    fun dismiss() {
        passed = true
        _required.value = false
    }

    companion object {
        /** 上游的判定：还没有服务商区域，或者没登录又没有可用的模型。 */
        fun shouldRequire(signedIn: Boolean, hasUsableModel: Boolean, providerFamilyDomain: String?): Boolean =
            providerFamilyDomain == null || (!signedIn && !hasUsableModel)
    }
}
