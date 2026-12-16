package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** 登录状态。 */
sealed interface AccountState {
    /** 还没从服务端恢复出来（刚连上）。 */
    data object Unknown : AccountState
    data object SignedOut : AccountState
    data class SignedIn(val providerId: String?, val user: JsonObject) : AccountState {
        val displayName: String get() = user.str("displayName")?.takeIf { it.isNotBlank() } ?: user.str("username")?.takeIf { it.isNotBlank() } ?: "ZCode"
        val id: String? get() = user.str("id")
        val avatarUrl: String? get() = user.str("avatarUrl")?.takeIf { it.isNotBlank() }
    }

    /** 本地检测到登录已过期，需要重新登录。 */
    data class ReauthRequired(val reason: String?) : AccountState
}

/** 一次登录进行到哪一步。 */
sealed interface LoginFlow {
    data object Idle : LoginFlow
    data class Waiting(val providerId: String, val authorizeUrl: String?) : LoginFlow
    data class Failed(val message: String) : LoginFlow
}

/**
 * 账号：登录态、登录流程、服务商区域设置。照上游的 `useRootOAuthEffects.ts`、`hooks/useOAuth.ts`、
 * `WelcomeScreen.tsx`、`lib/providerFamilyDomainSettings.ts` 和 `root/oauthProviderFamilySelectionRefresh.ts`。
 *
 * 登录流程：`startOAuthWithPolling` 拿到授权地址 → 交给 [openAuthorize] 打开 → 每秒问一次 `pollPendingOAuth`，
 * 直到返回 `kind: "session"` → 记下服务商区域和连接方式 → 重读服务商目录和模型目录。
 *
 * 授权地址在 App 自己的页面里打开（Q25 版，`ui/account/OAuthPage.kt`）：网页跳回 `zcode://oauth/callback` 时那一页当场接住，
 * 调 [handleCallback]，登录立刻完成。轮询留作兜底（用户从那一页转去系统浏览器时靠它收尾）。
 * 原来是直接交给系统浏览器：Q25 上的 Chrome 对自定义协议的跳转不会自动执行，用户输完密码回不到 App
 * （2026-12-05 用户实测）。
 */
class AccountStore(
    private val scope: CoroutineScope,
    private val openUrl: (String) -> Unit,
    /** 打开登录的授权地址：在 App 自己的页面里打开（不是系统浏览器）。 */
    private val openAuthorize: (String) -> Unit,
    /** 账号变了之后要做的事：重读模型目录。 */
    private val onProvidersChanged: () -> Unit,
    /** 服务端的设置。账号相关的几项（服务商区域、连接方式）也在这里读写。 */
    private val settingsStore: SettingsStore,
) {
    private var services: ZCodeServices? = null
    private val jobs = ArrayList<Job>()
    private var loginJob: Job? = null
    private var pendingCallback: String? = null

    private val _state = MutableStateFlow<AccountState>(AccountState.Unknown)
    val state: StateFlow<AccountState> = _state.asStateFlow()

    private val _providers = MutableStateFlow<List<JsonObject>?>(null)

    /** 可以用来登录的渠道；null 表示还没读到。 */
    val providers: StateFlow<List<JsonObject>?> = _providers.asStateFlow()

    private val _login = MutableStateFlow<LoginFlow>(LoginFlow.Idle)
    val login: StateFlow<LoginFlow> = _login.asStateFlow()

    /** 服务端的设置（这里只用得到 `providerFamilyDomain` 这些和账号有关的项）。 */
    val settings: StateFlow<JsonObject?> get() = settingsStore.settings

    private val _apiKeyUrls = MutableStateFlow<Map<String, String>>(emptyMap())

    /** 「获取 API Key」按钮打开的地址，按提供方（zai / bigmodel）。来自服务商设置里的内置模板。 */
    val apiKeyUrls: StateFlow<Map<String, String>> = _apiKeyUrls.asStateFlow()

    private val _restored = MutableStateFlow(false)

    /** 连上之后有没有恢复过登录态。界面等它变成 true 再决定要不要显示登录页。 */
    val restored: StateFlow<Boolean> = _restored.asStateFlow()

    /** 「服务商区域」：zai 或 bigmodel。还没有（第一次启动、或者从没登录过）就是 null。 */
    val providerFamilyDomain: String? get() = settings.value?.str("providerFamilyDomain")?.takeIf { it == "zai" || it == "bigmodel" }

    val signedIn: Boolean get() = _state.value is AccountState.SignedIn

    /** 连上服务端：恢复登录态、读渠道和设置、监听变化。 */
    fun bind(services: ZCodeServices) {
        this.services = services
        unbind()
        _restored.value = false
        _state.value = AccountState.Unknown
        jobs += scope.launch {
            runCatching { services.restoreCachedSession() }
                .onSuccess { applyRestored(it, runCatching { services.activeOAuthProvider() }.getOrNull()) }
                .onFailure {
                    Log.w(TAG, "restore session failed", it)
                    _state.value = AccountState.SignedOut
                }
            // 已经登录、但「服务商区域」还没记下来（比如上次登录后写设置失败了）：现在补上。
            if (_state.value is AccountState.SignedIn) runCatching { settleProviderFamily(services) }.onFailure { Log.w(TAG, "provider family settings after restore failed", it) }
            _restored.value = true
        }
        jobs += scope.launch { _providers.value = runCatching { services.oauthProviders() }.getOrNull() }
        // App 是被浏览器的回调拉起来的：那时服务还没连上，现在处理。
        pendingCallback?.let { pendingCallback = null; handleCallback(it) }
        jobs += scope.launch {
            _apiKeyUrls.value = runCatching { services.providerSettingsView() }.getOrDefault(jsonObj()).objects("providerTemplates").mapNotNull { template ->
                val url = template.sub("config")?.sub("access")?.str("apiKeyManagementUrl") ?: return@mapNotNull null
                template.str("templateId")?.removeSuffix("-api")?.let { it to url }
            }.toMap()
        }
        jobs += scope.launch {
            services.oauthSessionChanges().collect {
                // 别处登录 / 登出了（"signed-in" / "signed-out"）：按服务端的缓存重新读一次。
                runCatching { services.restoreCachedSession() }.onSuccess { applyRestored(it, runCatching { services.activeOAuthProvider() }.getOrNull()) }
            }
        }
        jobs += scope.launch {
            services.broadcastMessages().collect { message ->
                // 登录凭据在运行中失效了。
                if (message.str("channel") == "auth:zcode-jwt-invalid" && runCatching { services.activeOAuthProvider() }.getOrNull() == null) {
                    _state.value = AccountState.ReauthRequired("jwt-expired")
                }
            }
        }
    }

    fun unbind() {
        jobs.forEach { it.cancel() }
        jobs.clear()
        loginJob?.cancel()
        _login.value = LoginFlow.Idle
        _providers.value = null
    }

    private fun applyRestored(result: JsonObject, activeProvider: String?) {
        _state.value = when (result.str("status")) {
            "authenticated" -> AccountState.SignedIn(activeProvider, result.sub("userInfo") ?: jsonObj())
            "reauthentication-required" -> AccountState.ReauthRequired(result.str("reason"))
            else -> AccountState.SignedOut
        }
    }

    /**
     * 启动时要不要显示登录页（上游 useProviderAvailabilityLoginEntryGuard）：
     * 还没有服务商区域，或者没登录又没有可用的模型。
     */
    fun shouldShowWelcomeAtStartup(hasUsableModel: Boolean): Boolean =
        providerFamilyDomain == null || (!signedIn && !hasUsableModel)

    /** 开始登录：拿到授权地址后打开它（App 内的授权页），然后每秒问一次结果。 */
    fun startLogin(providerId: String) {
        val s = services ?: return
        loginJob?.cancel()
        _login.value = LoginFlow.Waiting(providerId, null)
        loginJob = scope.launch {
            try {
                val start = s.startOAuthWithPolling(providerId)
                val url = start.str("authorizeUrl")?.takeIf { it.isNotBlank() } ?: error(StringsSettings.ACCOUNT_NO_AUTHORIZE_URL)
                _login.value = LoginFlow.Waiting(providerId, url)
                openAuthorize(url)
                val deadline = System.currentTimeMillis() + LOGIN_TIMEOUT_MS
                while (isActive && System.currentTimeMillis() < deadline) {
                    delay(POLL_INTERVAL_MS)
                    val result = s.pollPendingOAuth()
                    if (result?.str("kind") == "session") {
                        finishLogin(s, providerId, result)
                        return@launch
                    }
                }
                if (isActive) _login.value = LoginFlow.Failed("timeout")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "login failed", error)
                if (isActive) _login.value = LoginFlow.Failed(error.message ?: "")
            }
        }
    }

    /** 用系统浏览器打开一个链接（登录页上的「获取 API Key」、用户协议这些）。 */
    fun openExternal(url: String) = openUrl(url)

    /**
     * 授权网页跳回了 `zcode://oauth/callback`（App 内授权页接住的，或者系统浏览器经深链送来的）。
     * 轮询通常也会发现，这里只是让登录更快完成；
     * 结果不是「拿到会话」（只是归因、重复、或者对不上）就什么都不做，交给轮询去收尾。
     */
    fun handleCallback(url: String) {
        val s = services
        if (s == null) {
            pendingCallback = url
            return
        }
        scope.launch {
            runCatching { s.handleOAuthCallback(url) }
                .onSuccess { result ->
                    if (result?.str("kind") == "session" && result.str("provider") != null) {
                        loginJob?.cancel()
                        loginJob = null
                        finishLogin(s, result.str("provider").orEmpty(), result)
                    }
                }
                .onFailure { Log.w(TAG, "oauth callback not applied", it) }
        }
    }

    /** 用户放弃登录。 */
    fun cancelLogin() {
        val pending = (_login.value as? LoginFlow.Waiting)?.providerId
        loginJob?.cancel()
        loginJob = null
        _login.value = LoginFlow.Idle
        val s = services ?: return
        if (pending != null) scope.launch { runCatching { s.cancelPendingOAuth(pending) }.onFailure { Log.w(TAG, "cancel pending login failed", it) } }
    }

    private suspend fun finishLogin(s: ZCodeServices, loginProvider: String, result: JsonObject) {
        _state.value = AccountState.SignedIn(result.str("provider") ?: loginProvider, result.sub("userInfo") ?: jsonObj())
        _login.value = LoginFlow.Idle
        runCatching { settleProviderFamily(s) }.onFailure { Log.w(TAG, "provider family settings after login failed", it) }
        afterAccountChanged(s)
    }

    /**
     * 把「服务商区域」这项设置理顺（上游 refreshLatestModelProviderFamilySelectionAfterLogin、
     * refreshRestoredOAuthProviderFamilyAfterStartup）：登录后和启动恢复登录态之后都走一遍。
     *
     *  - 区域已经记着、账号也还能用：不动。
     *  - 记着的区域这个账号用不了（换了一家的账号）：改成账号可用的第一个。
     *  - 还没有区域：取账号可用的第一个，并且把它的连接方式按 OAuth 登录记成「个人套餐」。
     *
     * 账号相关的设置服务端要求带旧值做并发校验，所以先读一遍、把读到的三个值原样带上。
     */
    private suspend fun settleProviderFamily(s: ZCodeServices) {
        val families = runCatching { s.accountAvailability() }.getOrNull()?.strings("families").orEmpty()
        val current = s.getSettings()
        val currentDomain = current.str("providerFamilyDomain")?.takeIf { it == "zai" || it == "bigmodel" }
        val selections = current["providerFamilyConnectionSelections"] as? JsonObject ?: jsonObj()
        var domain = currentDomain
        if (domain != null && families.isNotEmpty() && domain !in families) domain = families.first()
        if (domain == null) domain = families.firstOrNull()
        if (domain == null || (domain == currentDomain && selections[domain] != null)) return
        val changes = jsonObj(
            "providerFamilyDomain" to domain,
            "providerFamilyDomainUpdatedAt" to System.currentTimeMillis(),
            "providerFamilyDomainMigrated" to true,
            // 这个区域还没有连接方式时才写；已经有的代表用户的选择，不覆盖。
            "providerFamilyConnectionSelections" to if (selections[domain] == null) JsonObject(selections + (domain to jsonObj("kind" to "individual-coding-plan"))) else null,
        )
        val expected = jsonObj(
            "providerFamilyDomain" to currentDomain,
            "providerFamilyConnectionSelections" to selections,
            "providerFamilyDomainUpdatedAt" to (current.long("providerFamilyDomainUpdatedAt") ?: 0L),
        )
        s.updateSettings(changes, expected)
        settingsStore.reload()
    }

    /** 用 API Key 登录（上游 LoginApiKeyForm）：按内置模板新建一家带 Key 的服务商，模板找不到就报错。 */
    fun saveApiKey(providerChoice: String, apiKey: String, onDone: (Result<Unit>) -> Unit) {
        val s = services ?: return onDone(Result.failure(IllegalStateException(StringsSettings.SERVER_NOT_CONNECTED)))
        scope.launch {
            onDone(
                runCatching {
                    val templateId = if (providerChoice == "zai") "zai-api" else "bigmodel-api"
                    val access = s.providerSettingsView().objects("providerTemplates").firstOrNull { it.str("templateId") == templateId }
                        ?.sub("config")?.sub("access") ?: error("provider-missing")
                    s.createPersonalProvider(jsonObj("templateId" to templateId, "initialConfig" to jsonObj("access" to jsonObj("type" to access.str("type"), "apiKey" to apiKey))))
                    afterAccountChanged(s)
                },
            )
        }
    }

    /** API Key 表单上的「暂时跳过」：只表示用户认了当前的服务商区域，不写任何 Key。 */
    fun skipApiKey(providerChoice: String, onDone: (Result<Unit>) -> Unit = {}) {
        val s = services ?: return onDone(Result.failure(IllegalStateException(StringsSettings.SERVER_NOT_CONNECTED)))
        scope.launch {
            onDone(
                runCatching {
                    s.updateSettings(jsonObj("providerFamilyDomain" to providerChoice, "providerFamilyDomainUpdatedAt" to System.currentTimeMillis(), "providerFamilyDomainMigrated" to true))
                    settingsStore.reload()
                },
            )
        }
    }

    /**
     * 在模型设置页里给一家换了「连接方式」（上游 persistProviderFamilyModeForNavItem）：把这一家记成服务商区域、
     * 把它的连接方式记成个人套餐，然后重读服务商目录和模型目录。账号相关的设置要带旧值做并发校验。
     */
    fun selectConnection(family: String, onDone: (Result<Unit>) -> Unit = {}) {
        val s = services ?: return onDone(Result.failure(IllegalStateException(StringsSettings.SERVER_NOT_CONNECTED)))
        scope.launch {
            onDone(
                runCatching {
                    val current = s.getSettings()
                    val selections = current["providerFamilyConnectionSelections"] as? JsonObject ?: jsonObj()
                    val selection = jsonObj("kind" to "individual-coding-plan")
                    s.updateSettings(
                        jsonObj(
                            "providerFamilyDomain" to family,
                            "providerFamilyDomainUpdatedAt" to System.currentTimeMillis(),
                            "providerFamilyDomainMigrated" to true,
                            "providerFamilyConnectionSelections" to JsonObject(selections + (family to selection)),
                        ),
                        jsonObj(
                            "providerFamilyDomain" to current.str("providerFamilyDomain"),
                            "providerFamilyConnectionSelections" to selections,
                            "providerFamilyDomainUpdatedAt" to (current.long("providerFamilyDomainUpdatedAt") ?: 0L),
                        ),
                    )
                    settingsStore.reload()
                    afterAccountChanged(s)
                },
            )
        }
    }

    /** 登出（上游 handleLogout）：清掉登录态和服务商区域，重读服务商目录。做完调 [onDone]（上游在这之后重启 App）。 */
    fun logout(onDone: () -> Unit) {
        val s = services ?: return
        loginJob?.cancel()
        scope.launch {
            runCatching { s.logoutOAuth() }.onFailure { Log.w(TAG, "logout failed", it) }
            runCatching {
                s.updateSettings(jsonObj("providerFamilyDomain" to "", "providerFamilyDomainUpdatedAt" to System.currentTimeMillis(), "providerFamilyDomainMigrated" to true))
            }.onFailure { Log.w(TAG, "clear provider family failed", it) }
            _state.value = AccountState.SignedOut
            afterAccountChanged(s)
            onDone()
        }
    }

    private suspend fun afterAccountChanged(s: ZCodeServices) {
        settingsStore.reload()
        runCatching { s.refreshProviderSettings("root-provider-state-refresh") }.onFailure { Log.w(TAG, "refresh providers failed", it) }
        onProvidersChanged()
    }

    companion object {
        private const val TAG = "AccountStore"
        private const val POLL_INTERVAL_MS = 1_000L

        /** 上游把登录流程的有效期限制在 5 分钟以内。 */
        private const val LOGIN_TIMEOUT_MS = 5 * 60_000L

        /** 内置的登录渠道（上游 resolveSingleLoginProvider）：中文界面默认走国内，可以切到国际。 */
        const val PROVIDER_DOMESTIC = "zai_cn"
        const val PROVIDER_GLOBAL = "zai"
    }
}
