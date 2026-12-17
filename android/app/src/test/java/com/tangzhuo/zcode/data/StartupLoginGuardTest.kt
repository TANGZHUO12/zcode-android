package com.tangzhuo.zcode.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 启动时的登录守卫（对照上游 `root/useProviderAvailabilityLoginEntryGuard.ts`、`Root.tsx` 的 handleWelcomeScreenComplete
 * 和 onProviderFamilyDomainClearedAfterLogout）。
 */
class StartupLoginGuardTest {
    /** 全新安装、还没动：没登录、没填 Key、还没有服务商区域——要过登录页。 */
    private fun assertFreshInstall(guard: StartupLoginGuard) {
        assertTrue(guard.check(signedIn = false, hasUsableModel = false, providerFamilyDomain = null))
        assertTrue(guard.required.value)
    }

    @Test
    fun `a fresh install is held at the login page`() {
        assertFreshInstall(StartupLoginGuard())
    }

    @Test
    fun `skip closes the login page and it does not come back while the account stays signed out`() {
        // 1.7.1 修的：「暂时跳过」只记下服务商区域，人还是没登录、还是没有可用模型；这两条不能再把登录页弹回来。
        val guard = StartupLoginGuard()
        assertFreshInstall(guard)
        guard.dismiss()
        assertFalse(guard.required.value)
        // 设置重读、模型目录刷新、引擎重启后登录态重读：输入原样再来几次，都不弹回来。
        assertFalse(guard.check(signedIn = false, hasUsableModel = false, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.check(signedIn = false, hasUsableModel = false, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.required.value)
    }

    @Test
    fun `saving an API key or signing in also lets the user through`() {
        val guard = StartupLoginGuard()
        assertFreshInstall(guard)
        guard.dismiss()
        assertFalse(guard.check(signedIn = false, hasUsableModel = true, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.check(signedIn = true, hasUsableModel = true, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.required.value)
    }

    @Test
    fun `the login page comes back after logging out`() {
        // 上游 logout-provider-required：安卓版的登出一律清掉服务商区域，所以登出后一律重新拦（和 1.7.1 之前一样）。
        val guard = StartupLoginGuard()
        assertFalse(guard.check(signedIn = true, hasUsableModel = true, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.required.value)
        // 登出：登录态没了、服务商区域清掉了。
        assertTrue(guard.check(signedIn = false, hasUsableModel = false, providerFamilyDomain = null))
        assertTrue(guard.required.value)
    }

    @Test
    fun `logging out brings the page back even when a usable model remains`() {
        // 登出前过过登录页（跳过）→ 登录 → 再登出：从登录着变成没登录，照旧重新拦。
        val guard = StartupLoginGuard()
        assertFreshInstall(guard)
        guard.dismiss()
        assertFalse(guard.check(signedIn = true, hasUsableModel = true, providerFamilyDomain = "bigmodel"))
        assertTrue(guard.check(signedIn = false, hasUsableModel = true, providerFamilyDomain = null))
        assertTrue(guard.required.value)
    }

    @Test
    fun `before the user gets through the decision follows the latest state`() {
        // 自己填过 API Key 的用户：启动时模型目录要是晚到一步，先拦着、目录到了就放行（和 1.7.1 之前一样，不会钉死）。
        val guard = StartupLoginGuard()
        assertTrue(guard.check(signedIn = false, hasUsableModel = false, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.check(signedIn = false, hasUsableModel = true, providerFamilyDomain = "bigmodel"))
        assertFalse(guard.required.value)
    }

    @Test
    fun `the check itself follows upstream`() {
        // !providerFamilyDomain || (!user && !hasUsableProvider)
        assertTrue(StartupLoginGuard.shouldRequire(signedIn = false, hasUsableModel = false, providerFamilyDomain = "bigmodel"))
        assertTrue(StartupLoginGuard.shouldRequire(signedIn = false, hasUsableModel = true, providerFamilyDomain = null))
        assertTrue(StartupLoginGuard.shouldRequire(signedIn = true, hasUsableModel = true, providerFamilyDomain = null))
        assertFalse(StartupLoginGuard.shouldRequire(signedIn = true, hasUsableModel = false, providerFamilyDomain = "bigmodel"))
        // 没登录、但自己填过 API Key（有可用的模型）：不用过登录页。
        assertFalse(StartupLoginGuard.shouldRequire(signedIn = false, hasUsableModel = true, providerFamilyDomain = "bigmodel"))

        val guard = StartupLoginGuard()
        assertFalse(guard.check(signedIn = false, hasUsableModel = true, providerFamilyDomain = "zai"))
        assertFalse(guard.required.value)
    }
}
