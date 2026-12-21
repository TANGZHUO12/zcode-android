package com.tangzhuo.zcode.ui.account

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.AccountStore
import com.tangzhuo.zcode.data.LoginFlow
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec

private const val TERMS_URL = "https://zcode.z.ai/terms"
private const val PRIVACY_URL = "https://zcode.z.ai/privacy"

/** 启动标志的三段路径（上游 root/RootStartupLoading.tsx 的 ZCodeStartupLogo，画布 256×218）。 */
private val LOGO_PATHS = listOf(
    "M134.4 0.130152L116.48 25.6022C113.665 29.5699 109.054 32.0019 104.064 32.0019H6.3999V0C6.3999 0.130149 134.4 0.130152 134.4 0.130152Z",
    "M256 0.130127L102.401 217.732H0L153.599 0.130127H256Z",
    "M121.601 217.732L139.65 192.134C142.465 188.166 147.076 185.734 152.067 185.734H249.604V217.736H121.601V217.732Z",
)

/**
 * 登录页，照上游 WelcomeScreen：中间一张卡片，上面是标志、「欢迎来到 ZCode」和一句说明；
 * 下面的状态区有四种样子——还没开始（「浏览器授权登录」「使用 API key」、切换中国 / 国际）、
 * 等浏览器授权（「取消」「复制登录链接」）、出错（「重新登录」「取消」）、API Key 表单；最下面是用户协议和版权。
 *
 * 和手机有关的调整（上游是给鼠标做的）：按钮 44 / 40 高、切换区域那一行也能点得到；
 * 登录失败的提示直接显示在卡片里（上游是全局 toast）。
 */
@Composable
fun WelcomeScreen(model: AppModel, onClose: () -> Unit) {
    val account = model.account
    val state by account.state.collectAsStateWithLifecycle()
    val providers by account.providers.collectAsStateWithLifecycle()
    val login by account.login.collectAsStateWithLifecycle()
    // 默认走国内；界面语言只有中文，所以区域不跟着语言变，由用户自己切。
    var useGlobal by rememberSaveable { mutableStateOf(false) }
    var showApiKey by rememberSaveable { mutableStateOf(false) }
    val loginProvider = if (useGlobal) AccountStore.PROVIDER_GLOBAL else AccountStore.PROVIDER_DOMESTIC

    // 登录成功后这一页就没有必要留着了。
    LaunchedEffect(state) { if (state is AccountState.SignedIn) onClose() }

    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().background(material.background).padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.weight(1f))
        val cardShape = rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))
        Column(
            Modifier
                .fillMaxWidth()
                .widthIn(max = 384.dp)
                .shadow(6.dp, cardShape)
                .clip(cardShape)
                .background(material.background)
                .padding(32.dp),
            verticalArrangement = Arrangement.spacedBy(28.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                ZCodeLogoBadge()
                Column(verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(Zh.LOGIN_TITLE, style = ZCodeType.uiXl.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = material.onBackground)
                    Text(Zh.LOGIN_DESCRIPTION, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                }
            }
            // 状态区固定最小高度，切换状态时卡片不抖。
            Column(Modifier.fillMaxWidth().heightIn(min = 144.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
                val providerAvailable = providers?.any { it.str("id") == loginProvider && it.bool("enabled", true) } == true
                when {
                    login is LoginFlow.Waiting -> {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .height(44.dp)
                                .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
                                .background(colors.surface)
                                .border(1.dp, material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
                                .padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            LocalArtStyleSpec.current.progressIndicator(Modifier, material.onSurface, 16.dp, 2.dp)
                            Text(Zh.LOGIN_SINGLE_LOGIN_WAITING, style = ZCodeType.uiBase, color = material.onSurface)
                        }
                        SecondaryButton(Zh.LOGIN_OAUTH_CANCEL, Modifier.padding(top = 10.dp)) { account.cancelLogin() }
                        val authorizeUrl = (login as LoginFlow.Waiting).authorizeUrl
                        if (authorizeUrl != null) {
                            val clipboard = LocalClipboardManager.current
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 32.dp).padding(top = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(Zh.LOGIN_OAUTH_BROWSER_NOT_OPENED, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                                Text(
                                    Zh.LOGIN_OAUTH_COPY_LOGIN_LINK,
                                    style = ZCodeType.uiSm,
                                    color = colors.brand,
                                    modifier = Modifier.clickable {
                                        runCatching { clipboard.setText(AnnotatedString(authorizeUrl)) }
                                            .onSuccess { model.store.notify(Notice.Message(Zh.LOGIN_OAUTH_COPY_LINK_SUCCESS)) }
                                            .onFailure { model.store.notify(Notice.Message(Zh.LOGIN_OAUTH_COPY_LINK_FAILED)) }
                                    },
                                )
                            }
                        }
                    }

                    login is LoginFlow.Failed -> {
                        Text(Zh.LOGIN_OAUTH_LOGIN_FAILURE, style = ZCodeType.uiBase, color = material.error)
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            SecondaryButton(Zh.LOGIN_OAUTH_RETRY) { account.startLogin(loginProvider) }
                            SecondaryButton(Zh.LOGIN_OAUTH_CANCEL) { account.cancelLogin() }
                        }
                    }

                    showApiKey -> ApiKeyForm(model, onCancel = { showApiKey = false }, onComplete = onClose)

                    providers == null -> NoticeBox(spinning = true, text = Zh.LOGIN_OAUTH_LOADING_PROVIDERS)

                    else -> {
                        if (state is AccountState.ReauthRequired) WarningNotice(Zh.LOGIN_EXPIRED_DESCRIPTION)
                        if (!providerAvailable) WarningNotice(Zh.LOGIN_OAUTH_NO_PROVIDERS)
                        // Q25 版：授权网页在 App 内的页面里打开，不经过系统浏览器，所以按钮不再叫「浏览器授权登录」。
                        PrimaryButton(Texts.OAUTH_LOGIN, enabled = providerAvailable) { account.startLogin(loginProvider) }
                        SecondaryButton(Zh.LOGIN_USE_API_KEY, Modifier.padding(top = 10.dp)) { showApiKey = true }
                        // 上游是 28 高的一行、鼠标悬停才出下划线；触屏上常显下划线，方便点到。
                        Text(
                            if (useGlobal) Zh.LOGIN_SINGLE_LOGIN_SWITCH_TO_DOMESTIC else Zh.LOGIN_SINGLE_LOGIN_SWITCH_TO_GLOBAL,
                            style = ZCodeType.uiSm,
                            color = colors.foregroundSubtle,
                            textDecoration = TextDecoration.Underline,
                            modifier = Modifier
                                .padding(top = 12.dp)
                                .heightIn(min = 32.dp)
                                .clickable { useGlobal = !useGlobal }
                                .padding(vertical = 6.dp),
                        )
                    }
                }
            }
        }
        Spacer(Modifier.weight(1f))
        LoginFooter(model)
    }
}

/**
 * API Key 表单（上游 LoginApiKeyForm）：选提供方、填 Key、「继续」「取消」，最下面「暂时跳过」。
 * 「继续」存好了和「暂时跳过」都走 [onComplete] 把登录页关掉（上游的 onComplete；跳过只表示用户认了当前的服务商区域，不写任何 Key）。
 */
@Composable
private fun ApiKeyForm(model: AppModel, onCancel: () -> Unit, onComplete: () -> Unit) {
    val account = model.account
    val urls by account.apiKeyUrls.collectAsStateWithLifecycle()
    // 中文界面默认 BigModel（上游 resolveLoginApiKeyDefaultProvider）。
    var choice by rememberSaveable { mutableStateOf("bigmodel") }
    var apiKey by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val label = if (choice == "zai") Zh.LOGIN_API_KEY_PROVIDER_ZAI else Zh.LOGIN_API_KEY_PROVIDER_BIGMODEL
    // 主色底上的字跟随已解析主题的 onPrimary：涂鸦是原来的黑/白反色，国风是 onCinnabar。

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(Zh.LOGIN_API_KEY_TITLE, style = ZCodeType.uiBase.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium), color = material.onSurface)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("bigmodel" to Zh.LOGIN_API_KEY_PROVIDER_BIGMODEL, "zai" to Zh.LOGIN_API_KEY_PROVIDER_ZAI).forEach { (id, text) ->
                val selected = id == choice
                Text(
                    text,
                    style = ZCodeType.uiBase,
                    color = if (selected) material.onPrimary else material.onSurface,
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp)
                        .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
                        .background(if (selected) colors.brand else Color.Transparent)
                        .border(1.dp, if (selected) colors.brand else material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
                        .clickable { choice = id }
                        .wrapContentSize(Alignment.Center),
                )
            }
        }
        PasswordField(
            value = apiKey,
            onValueChange = { apiKey = it },
            placeholder = Zh.LOGIN_API_KEY_PLACEHOLDER,
            linkText = Zh.LOGIN_API_KEY_GET_API_KEY.takeIf { apiKey.isBlank() && urls[choice] != null },
            onLinkClick = { urls[choice]?.let(account::openExternal) },
        )
        if (error != null) Text(error.orEmpty(), style = ZCodeType.uiSm, color = material.error)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PrimaryButton(
                Zh.LOGIN_API_KEY_CONTINUE,
                enabled = !busy && apiKey.isNotBlank(),
                modifier = Modifier.weight(1f),
            ) {
                busy = true
                error = null
                account.saveApiKey(choice, apiKey.trim()) { result ->
                    busy = false
                    result.onSuccess { onComplete() }.onFailure { error = Zh.LOGIN_API_KEY_SAVE_ERROR.replace("{error}", if (it.message == "provider-missing") Zh.LOGIN_API_KEY_PROVIDER_MISSING_ERROR.replace("{provider}", label) else it.message.orEmpty()) }
                }
            }
            SecondaryButton(Zh.LOGIN_API_KEY_CANCEL, enabled = !busy, modifier = Modifier.weight(1f), onClick = onCancel)
        }
        Text(
            Zh.LOGIN_SKIP,
            style = ZCodeType.uiBase,
            color = colors.brand,
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clickable(enabled = !busy) {
                    busy = true
                    account.skipApiKey(choice) { result ->
                        busy = false
                        result.onSuccess { onComplete() }.onFailure { error = Zh.LOGIN_API_KEY_SKIP_ERROR.replace("{error}", it.message.orEmpty()) }
                    }
                }
                .padding(vertical = 6.dp),
        )
    }
}

/** 密码输入框（高 40）；[linkText] 不为空时显示在右端（「获取 API Key」）。 */
@Composable
private fun PasswordField(value: String, onValueChange: (String) -> Unit, placeholder: String, linkText: String?, onLinkClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .height(40.dp)
            .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .border(1.dp, material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            textStyle = ZCodeType.uiBase.copy(color = material.onSurface),
            cursorBrush = SolidColor(material.onSurface),
            decorationBox = { inner ->
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(placeholder, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, maxLines = 1)
                    inner()
                }
            },
        )
        if (linkText != null) {
            Text(linkText, style = ZCodeType.uiBase, color = colors.brand, modifier = Modifier.clickable(onClick = onLinkClick).padding(vertical = 8.dp))
        }
    }
}

/** 标志：64 的圆角方块，深色渐变底、一圈很淡的描边，中间是白色的 Z。 */
@Composable
private fun ZCodeLogoBadge() {
    val shape = rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))
    Box(
        Modifier
            .size(64.dp)
            .clip(shape)
            .background(Brush.verticalGradient(listOf(Color(0xFF000000), Color(0xFF151718))))
            .border(1.dp, Color.White.copy(alpha = 0.10f), shape),
        contentAlignment = Alignment.Center,
    ) {
        val paths = remember { LOGO_PATHS.map { PathParser().parsePathString(it).toPath() } }
        Canvas(Modifier.size(40.dp, 34.dp)) {
            withTransform({ scale(size.width / 256f, size.height / 218f, pivot = Offset.Zero) }) {
                for (path in paths) drawPath(path, Color.White)
            }
        }
    }
}

/** 页脚：「登录即表示同意 用户协议 和 隐私政策」和版权。 */
@Composable
private fun LoginFooter(model: AppModel) {
    val subtle = ZCodeTheme.colors.foregroundSubtle
    Column(Modifier.padding(bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(Zh.LOGIN_AGREEMENT_PREFIX, style = ZCodeType.uiXs, color = subtle)
            Text(Zh.LOGIN_AGREEMENT_TERMS, style = ZCodeType.uiXs, color = subtle, textDecoration = TextDecoration.Underline, modifier = Modifier.clickable { model.account.openExternal(TERMS_URL) })
            Text(Zh.LOGIN_AGREEMENT_CONJUNCTION, style = ZCodeType.uiXs, color = subtle)
            Text(Zh.LOGIN_AGREEMENT_PRIVACY, style = ZCodeType.uiXs, color = subtle, textDecoration = TextDecoration.Underline, modifier = Modifier.clickable { model.account.openExternal(PRIVACY_URL) })
        }
        Text(Zh.LOGIN_COPYRIGHT, style = ZCodeType.uiXs, color = subtle)
    }
}

@Composable
private fun NoticeBox(spinning: Boolean, text: String) {
    val colors = ZCodeTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.surface)
            .border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .padding(horizontal = 16.dp, vertical = 24.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (spinning) LocalArtStyleSpec.current.progressIndicator(Modifier, MaterialTheme.colorScheme.onSurface, 16.dp, 2.dp)
        Text(text, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** 警告色的提示条（border-warning/40 bg-warning/10 text-warning）。 */
@Composable
private fun WarningNotice(text: String) {
    val colors = ZCodeTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.warning.copy(alpha = 0.10f))
            .border(1.dp, colors.warning.copy(alpha = 0.40f), rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        androidx.compose.material3.Icon(ZIcons.CircleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(16.dp))
        Text(text, style = ZCodeType.uiBase, color = colors.warning)
    }
}

/** 主按钮：高 44，主色底。 */
@Composable
private fun PrimaryButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    // 主色底上的字跟随已解析主题的 onPrimary：涂鸦是原来的黑/白反色，国风是 onCinnabar。
    val label = MaterialTheme.colorScheme.onPrimary
    Box(
        modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .background(if (enabled) colors.brand else colors.tag)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = ZCodeType.uiBase.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium), color = if (enabled) label else colors.foregroundSubtlest)
    }
}

/** 次按钮：高 40，描边、透明底。 */
@Composable
private fun SecondaryButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    Box(
        modifier
            .fillMaxWidth()
            .height(40.dp)
            .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .border(1.dp, material.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = ZCodeType.uiBase, color = if (enabled) material.onSurface else ZCodeTheme.colors.foregroundSubtlest)
    }
}
