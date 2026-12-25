package com.tangzhuo.zcode.ui.settings

import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.NasClient
import com.tangzhuo.zcode.data.NasPrefs
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.panel.LocalizedAssets
import com.tangzhuo.zcode.ui.plural
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

/**
 * 设置里的「NAS 辅助」（1.5.8，用户 2026-12-08 定：这一版只做局域网）。
 *
 * NAS 上跑一个空的 Linux 盒子（仓库 nas/ 里的工具站），手机上装不上的工具（Kotlin、git、pandas 这些）在 NAS 上跑，
 * 模型还在手机上。设置页只做四件事：配对一次、选配合方式、选工具保留多久、看看盒子健不健康。
 * 配对把一条用户级的 MCP 服务器（名字 nas）写好，模型就能看到 NAS 的工具。
 *
 * 用户不该看见网址、请求头、JSON：第一次要么填一次 NAS 的地址（App 自己去问 /pair-code，用户只点一下），
 * 要么把 NAS 网页上复制的配对码粘进来。
 */
@Composable
fun NasSection(model: AppModel) {
    val context = LocalContext.current
    val prefs = remember { NasPrefs(context) }
    val actions = model.nas
    val transactionBusy by actions.busy.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var paired by remember { mutableStateOf(prefs.paired) }
    var enabled by remember { mutableStateOf(prefs.enabled) }
    var base by remember { mutableStateOf(prefs.base) }
    var name by remember { mutableStateOf(prefs.name) }
    var mode by remember { mutableStateOf(prefs.mode) }
    var address by remember { mutableStateOf("") }
    var pairCode by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var health by remember { mutableStateOf<JsonObject?>(null) }
    var ttlChoices by remember { mutableStateOf(listOf(1, 3, 7, 30, 0)) }
    var ttlHours by remember { mutableStateOf(1) }
    var confirmCleanup by remember { mutableStateOf(false) }
    var showGuide by remember { mutableStateOf(false) }
    var lastDownload by remember { mutableStateOf(prefs.lastDownloadAt) }
    var addressHint by remember { mutableStateOf<String?>(null) }
    var codeHint by remember { mutableStateOf<String?>(null) }

    DisposableEffect(prefs) {
        val stop = prefs.observeChanges {
            paired = prefs.paired
            enabled = prefs.enabled
            base = prefs.base
            name = prefs.name
            mode = prefs.mode
            lastDownload = prefs.lastDownloadAt
        }
        onDispose(stop)
    }

    fun fail(error: Throwable) {
        message = when (error) {
            is NasClient.NasError -> error.message
            else -> error.message ?: error.toString()
        }
    }

    suspend fun checkHealth() {
        if (!prefs.paired) return
        runCatching { NasClient.health(prefs.base, prefs.token) }
            .onSuccess { health = it; message = null }
            .onFailure { health = null; fail(it) }
    }

    suspend fun loadTtl() {
        if (!prefs.paired) return
        runCatching { NasClient.settings(prefs.base, prefs.token) }.onSuccess { result ->
            result["choices"]?.let { choices ->
                val list = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(choices.toString()).jsonArray.mapNotNull { it.jsonPrimitive.intOrNull } }.getOrNull()
                if (!list.isNullOrEmpty()) ttlChoices = list
            }
            result["toolTtlHours"]?.jsonPrimitive?.intOrNull?.let { ttlHours = it }
        }
    }

    LaunchedEffect(paired) {
        if (paired) {
            checkHealth()
            loadTtl()
        }
    }

    /**
     * 把配对结果写进 MCP 配置（名字 nas，用户级），并记下地址、钥匙、配合方式。
     * 地址在这里再过一遍「只许局域网」的检查（[NasClient.baseOf]）：填地址和粘配对码两条路都汇到这里，
     * 写进配置的地址只认检查之后的那个，配对码里藏了别的地址也进不来。
     */
    suspend fun applyPairing(baseUrl: String, token: String, pairedMode: String, hostName: String): Boolean {
        val root = NasClient.baseOf(baseUrl)
        actions.pair(root, token, pairedMode, hostName)
        paired = true
        enabled = true
        base = prefs.base
        name = prefs.name
        mode = pairedMode
        return true
    }

    fun pairByAddress() {
        val input = address.trim()
        if (input.isEmpty()) { addressHint = Texts.NAS_ADDRESS_EMPTY; return }
        addressHint = null
        scope.launch {
            busy = Texts.NAS_PAIRING
            message = null
            runCatching {
                val root = NasClient.baseOf(input)
                val info = NasClient.info(root)
                if (info.str("service") != "zcode-nas") throw NasClient.NasError(Texts.NAS_NOT_A_STATION)
                if (info["pairingOpen"]?.jsonPrimitive?.content != "true") throw NasClient.NasError(Texts.NAS_PAIRING_CLOSED)
                val code = NasClient.pairCode(root, mode)
                val url = code.str("url").orEmpty().ifEmpty { "$root/mcp" }
                val headers = code["headers"] as? JsonObject
                val token = headers?.get("Authorization")?.jsonPrimitive?.content?.removePrefix("Bearer ")?.trim().orEmpty()
                if (token.isEmpty()) throw NasClient.NasError(Texts.NAS_PAIRING_FAILED)
                val pairedMode = code.str("mode") ?: mode
                val derivedBase = url.substringBeforeLast("/mcp").trimEnd('/')
                applyPairing(derivedBase.ifEmpty { root }, token, pairedMode, info.str("name").orEmpty())
            }.onFailure { fail(it) }
            busy = null
            if (paired) { checkHealth(); loadTtl() }
        }
    }

    fun pairByCode() {
        val text = pairCode.trim()
        if (text.isEmpty()) { codeHint = Texts.NAS_CODE_EMPTY; return }
        codeHint = null
        scope.launch {
            busy = Texts.NAS_PAIRING
            message = null
            runCatching {
                val uri = android.net.Uri.parse(text)
                if (uri.scheme != "zcode-nas" || uri.host != "pair") throw NasClient.NasError(Texts.NAS_CODE_INVALID)
                if (uri.getQueryParameter("v") != "1") throw NasClient.NasError(Texts.NAS_CODE_VERSION)
                val url = uri.getQueryParameter("u").orEmpty()
                val key = uri.getQueryParameter("k").orEmpty()
                val pairedMode = uri.getQueryParameter("m")?.takeIf { it == NasPrefs.MODE_STRONG } ?: NasPrefs.MODE_NECESSARY
                if (url.isEmpty() || key.isEmpty()) throw NasClient.NasError(Texts.NAS_CODE_INVALID)
                applyPairing(url.substringBeforeLast("/mcp").trimEnd('/'), key, pairedMode, url.substringAfter("://").substringBefore(':'))
            }.onFailure { fail(it) }
            busy = null
            if (paired) { checkHealth(); loadTtl() }
        }
    }

    fun setMode(next: String) {
        if (next == mode) return
        scope.launch {
            busy = Texts.NAS_MODE
            message = null
            runCatching { actions.setMode(next) }.onSuccess {
                mode = next
                message = Texts.NAS_MODE_CHANGED
            }.onFailure { fail(it) }
            busy = null
        }
    }

    fun setEnabled(next: Boolean) {
        if (next == prefs.enabled || !paired) return
        scope.launch {
            busy = Texts.NAS_ENABLE
            message = null
            runCatching { actions.setEnabled(next) }.onSuccess { skill ->
                enabled = next
                if (skill.sub("skill")?.bool("keptUserSkill") == true) message = StringsSettings.NAS_USER_SKILL_KEPT
            }.onFailure { error ->
                enabled = prefs.enabled
                fail(error)
            }
            busy = null
        }
    }

    // 下载工具站压缩包：先让用户选保存到哪（系统文件选择器），再下载。20 分钟内只能下一次。
    fun downloadTo(uri: android.net.Uri?) {
        if (uri == null) return
        scope.launch {
            busy = Texts.NAS_DOWNLOADING
            message = null
            runCatching {
                withContext(kotlinx.coroutines.Dispatchers.IO) {
                    val output = context.contentResolver.openOutputStream(uri) ?: throw NasClient.NasError(Texts.NAS_DOWNLOAD_FAILED)
                    output.use { NasClient.downloadPackage(it) }
                }
            }.onSuccess {
                prefs.lastDownloadAt = System.currentTimeMillis()
                lastDownload = prefs.lastDownloadAt
                message = Texts.NAS_DOWNLOADED
            }.onFailure { fail(it) }
            busy = null
        }
    }
    val savePackage = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri -> downloadTo(uri) }
    val waitMinutes = ((WAIT_BETWEEN_DOWNLOADS_MS - (System.currentTimeMillis() - lastDownload)) / 60_000L + 1).coerceAtLeast(1)

    SettingsSectionFrame(
        model,
        Texts.SETTINGS_NAS_TITLE,
        description = Texts.NAS_INTRO,
        needsSettings = false,
        actions = {
            ZButton(Texts.NAS_GUIDE, onClick = { showGuide = true })
        },
    ) {
        SettingsCard {
            SettingsRow(Texts.NAS_DOWNLOAD, description = Texts.NAS_DOWNLOAD_DESC) {
                if (System.currentTimeMillis() - lastDownload < WAIT_BETWEEN_DOWNLOADS_MS) {
                    Text(Texts.NAS_DOWNLOAD_WAIT.replace("{minutes}", waitMinutes.toString()), style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle, textAlign = TextAlign.End, modifier = Modifier.width(160.dp))
                } else {
                    ZButton(Texts.NAS_DOWNLOAD_BUTTON, enabled = busy == null, onClick = { savePackage.launch("zcode-nas.zip") })
                }
            }
        }
        SettingsCard {
            SettingsRow(Texts.NAS_ENABLE, description = Texts.NAS_ENABLE_DESC) {
                com.tangzhuo.zcode.ui.settings.ZSwitch(
                    checked = enabled && paired,
                    enabled = paired && busy == null && transactionBusy == 0,
                    onCheckedChange = { setEnabled(it) },
                )
            }
        }

        if (!paired) {
            Text(Texts.NAS_NOT_PAIRED_HINT, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
            SettingsCard {
                SettingsRow(Texts.NAS_ADDRESS, description = Texts.NAS_ADDRESS_DESC, wide = true) {
                    ZTextField(
                        value = address,
                        onValueChange = { address = it; addressHint = null },
                        modifier = Modifier.fillMaxWidth(),
                        placeholder = Texts.NAS_ADDRESS_PLACEHOLDER,
                        singleLine = true,
                        mono = true,
                    )
                }
                SettingsRow(Texts.NAS_MODE, description = Texts.NAS_MODE_DESC, wide = true) {
                    ZSelect(
                        value = mode,
                        options = listOf(NasPrefs.MODE_NECESSARY to Texts.NAS_MODE_NECESSARY, NasPrefs.MODE_STRONG to Texts.NAS_MODE_STRONG),
                        onSelect = { mode = it },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    ZButton(if (busy != null) Texts.NAS_PAIRING else Texts.NAS_CONNECT, enabled = busy == null, onClick = { pairByAddress() })
                    (addressHint ?: busy)?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.warning, maxLines = 2) }
                }
            }
            Text(Texts.NAS_CODE_HINT, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            SettingsCard {
                SettingsRow(Texts.NAS_CODE, description = Texts.NAS_CODE_DESC, wide = true) {
                    ZTextField(
                        value = pairCode,
                        onValueChange = { pairCode = it; codeHint = null },
                        modifier = Modifier.fillMaxWidth(),
                        placeholder = "zcode-nas://pair?…",
                        singleLine = true,
                        mono = true,
                    )
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    ZButton(Texts.NAS_CONNECT, enabled = busy == null, onClick = { pairByCode() })
                    (codeHint ?: busy)?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.warning, maxLines = 2) }
                }
            }
        } else {
            // 已配对：状态、配合方式、工具保留、体检。
            SettingsCard {
                SettingsRow(Texts.NAS_STATUS, description = health?.let { verdictLine(it) } ?: message ?: Texts.NAS_STATUS_UNKNOWN) {
                    ZButton(Texts.NAS_TEST, enabled = busy == null, onClick = { scope.launch { busy = Texts.NAS_TESTING; checkHealth(); busy = null } })
                }
                SettingsRow(Texts.NAS_MODE, description = Texts.NAS_MODE_DESC, wide = true) {
                    ZSelect(
                        value = mode,
                        options = listOf(NasPrefs.MODE_NECESSARY to Texts.NAS_MODE_NECESSARY, NasPrefs.MODE_STRONG to Texts.NAS_MODE_STRONG),
                        onSelect = { setMode(it) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SettingsRow(Texts.NAS_TTL, description = Texts.NAS_TTL_DESC, wide = true) {
                    ZSelect(
                        value = ttlHours.toString(),
                        options = ttlChoices.map { hours -> hours.toString() to ttlLabel(hours) },
                        onSelect = { chosen ->
                            val hours = chosen.toIntOrNull() ?: return@ZSelect
                            scope.launch {
                                runCatching { NasClient.setToolTtl(prefs.base, prefs.token, hours) }
                                    .onSuccess { ttlHours = hours; message = Texts.NAS_TTL_CHANGED }
                                    .onFailure { fail(it) }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SettingsRow(Texts.NAS_BOX, description = health?.let { linesSummary(it) } ?: Texts.NAS_BOX_UNKNOWN) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ZButton(Texts.NAS_CHECK, enabled = busy == null, onClick = { scope.launch { busy = Texts.NAS_CHECKING; checkHealth(); busy = null } })
                        ZButton(Texts.NAS_REPAIR, enabled = busy == null, onClick = {
                            scope.launch {
                                busy = Texts.NAS_REPAIRING
                                runCatching { NasClient.repair(prefs.base, prefs.token) }.onSuccess { checkHealth(); message = Texts.NAS_REPAIRED }.onFailure { fail(it) }
                                busy = null
                            }
                        })
                        ZButton(Texts.NAS_CLEANUP, danger = true, enabled = busy == null, onClick = { confirmCleanup = true })
                    }
                }
            }
            // 「要重建盒子」是看体检结论是哪一种（[nasBoxVerdict]），不是拿界面文案做比较；服务端的结论原句照旧显示在上面。
            if (nasBoxVerdict(health?.str("verdict")) == NasBoxVerdict.REBUILD) {
                InlineNoticeBar(Texts.NAS_NEED_REBUILD, NoticeTone.Warning)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Texts.NAS_FORGET, outline = true, enabled = busy == null && transactionBusy == 0, onClick = {
                    scope.launch {
                        busy = Texts.NAS_FORGET
                        message = null
                        runCatching { actions.forget() }.onSuccess {
                            paired = false
                            enabled = false
                            health = null
                        }.onFailure { fail(it) }
                        busy = null
                    }
                })
            }
        }

        if (busy != null) Text(busy ?: "", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        message?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }

        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(Texts.NAS_OPEN_SOURCE, style = ZCodeType.uiSm, color = ZCodeTheme.colors.brand, modifier = Modifier.padding(end = 8.dp))
            Text("github.com/TANGZHUO12/zcode-nas", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.weight(1f))
            ZButton(Texts.NAS_OPEN, onClick = { uriHandler.openUri("https://github.com/TANGZHUO12/zcode-nas") })
        }
    }

    if (confirmCleanup) {
        ConfirmDialog(
            title = Texts.NAS_CLEANUP_TITLE,
            description = Texts.NAS_CLEANUP_DESC,
            confirmLabel = Texts.NAS_CLEANUP,
            onDismiss = { confirmCleanup = false },
            onConfirm = {
                confirmCleanup = false
                scope.launch {
                    busy = Texts.NAS_CLEANING
                    runCatching { NasClient.cleanup(prefs.base, prefs.token) }.onSuccess { checkHealth(); message = Texts.NAS_CLEANED }.onFailure { fail(it) }
                    busy = null
                }
            },
        )
    }

    if (showGuide) {
        // 说明按界面语言取（中文是默认那一份，英文是 nas-guide-en-US.txt）；哪一份都读不到就当空的。语言变了重新读。
        val guide = remember(AppLanguage.current) {
            runCatching { LocalizedAssets.open(context, LocalizedAssets.standalone("nas-guide.txt"))?.bufferedReader()?.readText().orEmpty() }.getOrDefault("")
        }
        ZDialog(onDismissRequest = { showGuide = false }, title = Texts.NAS_GUIDE_TITLE) {
            Text(
                guide,
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                ZButton(Texts.NAS_GUIDE_CLOSE, onClick = { showGuide = false })
            }
        }
    }
}

private fun verdictLine(health: JsonObject): String {
    val verdict = health.str("verdict") ?: return Texts.NAS_STATUS_UNKNOWN
    val advice = health.str("advice").orEmpty()
    return if (advice.isBlank()) verdict else "$verdict · $advice"
}

private fun linesSummary(health: JsonObject): String {
    val lines = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(health["lines"].toString()).jsonArray.mapNotNull { it.jsonPrimitive.content } }.getOrNull().orEmpty()
    return lines.take(4).joinToString("\n")
}

private fun ttlLabel(hours: Int): String = when (hours) {
    0 -> Texts.NAS_TTL_NEVER
    24 -> Texts.NAS_TTL_DAY
    72 -> Texts.NAS_TTL_3DAY
    168 -> Texts.NAS_TTL_7DAY
    720 -> Texts.NAS_TTL_30DAY
    // 服务端给了清单外的时长：整天数说「N 天」，其余说「N 小时」（词条是上游的 conversationShare.ttl.*，英文分单复数）。
    else -> if (hours % 24 == 0) {
        plural(hours / 24, one = Zh.CONVERSATION_SHARE_TTL_DAY, other = Zh.CONVERSATION_SHARE_TTL_DAYS)
    } else {
        plural(hours, one = Zh.CONVERSATION_SHARE_TTL_HOUR, other = Zh.CONVERSATION_SHARE_TTL_HOURS)
    }
}

/**
 * 盒子体检的结论有哪几种。工具站 `/health` 返回的 `verdict` 是一句中文（好 / 有小毛病 / 需要重置 / 需要重建盒子，见 nas/src/nas-mcp.mjs
 * 的 doctor），没有另给状态码；界面上要按结论做判断的地方先把句子对回这几种（[nasBoxVerdict]），显示时仍用服务端的原句。
 */
internal enum class NasBoxVerdict { OK, MINOR, RESET, REBUILD }

/** 服务端的结论原句 → 是哪一种。认不出的（工具站以后加了新结论）返回 null，界面不把它当成任何一种已知的情况。 */
internal fun nasBoxVerdict(verdict: String?): NasBoxVerdict? = when (verdict?.trim()) {
    "好" -> NasBoxVerdict.OK
    "有小毛病" -> NasBoxVerdict.MINOR
    "需要重置" -> NasBoxVerdict.RESET
    "需要重建盒子" -> NasBoxVerdict.REBUILD
    else -> null
}

/** 下载工具站压缩包的最小间隔：20 分钟。 */
private const val WAIT_BETWEEN_DOWNLOADS_MS = 20 * 60_000L
