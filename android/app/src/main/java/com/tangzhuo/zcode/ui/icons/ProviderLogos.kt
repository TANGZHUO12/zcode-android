package com.tangzhuo.zcode.ui.icons

// 由 tools/gen-provider-logos.mjs 从 ZCode 桌面版的服务商图标生成，不要手改。
// 素材在 upstream/ZCode/packages/ui/src/assets/provider-icons/（Apache-2.0，各图标来自对应厂商的官方品牌素材）。

import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.R

/**
 * 按配置里的 `logo.key` 找到 ZCode 内置的服务商图标（上游 ProviderLogo.tsx 的 BUILTIN_PROVIDER_LOGO_ASSETS）。
 * 位图的给出资源号（见 [bitmapRes]），矢量的在下面；都不是就交给调用方回退成通用的盒子图标。
 */
object ProviderLogos {
    /** bigmodel，上游 assets/provider-icons/logo-bigmodel.svg */
    val Bigmodel: ImageVector by lazy {
        ImageVector.Builder(name = "provider-bigmodel", defaultWidth = 16.dp, defaultHeight = 16.dp, viewportWidth = 16f, viewportHeight = 16f).apply {
            addGroup(translationX = 0f, translationY = 0f)
            addPath(pathData = addPathNodes("M8.00351 0.142578L14.9084 8.01458L8.00351 15.883L1.10217 8.01458L8.00351 0.142578Z"), fill = SolidColor(Color(0xFFFFFFFF)))
            addPath(pathData = addPathNodes("M14.9084 4.07858V8.01102H13.8417C13.8417 8.01102 11.7013 8.12124 9.87372 6.25813C7.96083 4.30613 8.0035 1.78169 8.0035 1.78169V0.142578L14.9084 4.07858Z"), fill = Brush.linearGradient(colorStops = arrayOf(0.00f to Color(0xFF8C8AF4), 1.00f to Color(0xFF2556D3)), start = Offset(8.00484f, 4.07834f), end = Offset(14.9077f, 4.07834f)))
            addPath(pathData = addPathNodes("M1.10217 4.07858V8.01102H2.16884C2.16884 8.01102 4.30928 8.12124 6.13684 6.25813C8.04973 4.30613 8.00706 1.78169 8.00706 1.78169V0.142578L1.10217 4.07858Z"), fill = Brush.linearGradient(colorStops = arrayOf(0.00f to Color(0xFF8C8AF4), 1.00f to Color(0xFF2556D3)), start = Offset(1.10217f, 4.07834f), end = Offset(8.00501f, 4.07834f)))
            addPath(pathData = addPathNodes("M1.10217 11.9474V8.01491H2.16884C2.16884 8.01491 4.30928 7.90468 6.13684 9.76779C8.04973 11.7198 8.00706 14.2442 8.00706 14.2442V15.8833L1.10217 11.9474Z"), fill = Brush.linearGradient(colorStops = arrayOf(0.00f to Color(0xFF3091D6), 1.00f to Color(0xFF89A2F4)), start = Offset(1.10217f, 11.9478f), end = Offset(8.00501f, 11.9478f)))
            addPath(pathData = addPathNodes("M14.9084 11.9474V8.01491H13.8417C13.8417 8.01491 11.7013 7.90468 9.87372 9.76779C7.96083 11.7198 8.0035 14.2442 8.0035 14.2442V15.8833L14.9084 11.9474Z"), fill = Brush.linearGradient(colorStops = arrayOf(0.00f to Color(0xFF2362D2), 1.00f to Color(0xFF8898F3)), start = Offset(8.00484f, 11.9478f), end = Offset(14.9077f, 11.9478f)))
            clearGroup()
        }.build()
    }

    /** openrouter，上游 assets/provider-icons/model-provider-openrouter-light.svg */
    val Openrouter: ImageVector by lazy {
        ImageVector.Builder(name = "provider-openrouter", defaultWidth = 1024.dp, defaultHeight = 1024.dp, viewportWidth = 1024f, viewportHeight = 1024f).apply {
            addPath(pathData = addPathNodes("M728.039 234C819.325 234 893.323 308.62 893.323 400.668C893.323 492.716 819.325 567.336 728.039 567.336L891.984 732.656C912.81 753.655 898.061 789.56 868.613 789.56H397.472C245.333 789.56 122 665.193 122 511.78C122 358.367 245.333 234 397.472 234H728.039ZM397.472 345.112C306.189 345.112 232.189 419.732 232.189 511.78C232.189 603.828 306.189 678.448 397.472 678.448C488.756 678.448 562.756 603.828 562.756 511.78C562.756 419.732 488.756 345.112 397.472 345.112Z"), fill = SolidColor(Color(0xFF7624F4)))
        }.build()
    }

    /** openrouter（深色主题），上游 assets/provider-icons/model-provider-openrouter-dark.svg */
    val OpenrouterDark: ImageVector by lazy {
        ImageVector.Builder(name = "provider-openrouter-dark", defaultWidth = 1024.dp, defaultHeight = 1024.dp, viewportWidth = 1024f, viewportHeight = 1024f).apply {
            addPath(pathData = addPathNodes("M728.039 234C819.325 234 893.323 308.62 893.323 400.668C893.323 492.716 819.325 567.336 728.039 567.336L891.984 732.656C912.81 753.655 898.061 789.56 868.613 789.56H397.472C245.333 789.56 122 665.193 122 511.78C122 358.367 245.333 234 397.472 234H728.039ZM397.472 345.112C306.189 345.112 232.189 419.732 232.189 511.78C232.189 603.828 306.189 678.448 397.472 678.448C488.756 678.448 562.756 603.828 562.756 511.78C562.756 419.732 488.756 345.112 397.472 345.112Z"), fill = SolidColor(Color(0xFFC8FF00)))
        }.build()
    }

    /** opencode，上游 assets/provider-icons/model-provider-opencode-light.svg */
    val Opencode: ImageVector by lazy {
        ImageVector.Builder(name = "provider-opencode", defaultWidth = 300.dp, defaultHeight = 300.dp, viewportWidth = 300f, viewportHeight = 300f).apply {
            addGroup(translationX = 30f, translationY = 0f)
            addGroup(translationX = 0f, translationY = 0f)
            addPath(pathData = addPathNodes("M240 0H0V300H240V0Z"), fill = SolidColor(Color(0xFFFFFFFF)))
            addGroup(translationX = 0f, translationY = 0f)
            addPath(pathData = addPathNodes("M180 240H60V120H180V240Z"), fill = SolidColor(Color(0xFFCFCECD)))
            addPath(pathData = addPathNodes("M180 60H60V240H180V60ZM240 300H0V0H240V300Z"), fill = SolidColor(Color(0xFF211E1E)))
            clearGroup()
            clearGroup()
            clearGroup()
        }.build()
    }

    /** opencode（深色主题），上游 assets/provider-icons/model-provider-opencode-dark.svg */
    val OpencodeDark: ImageVector by lazy {
        ImageVector.Builder(name = "provider-opencode-dark", defaultWidth = 300.dp, defaultHeight = 300.dp, viewportWidth = 300f, viewportHeight = 300f).apply {
            addGroup(translationX = 30f, translationY = 0f)
            addGroup(translationX = 0f, translationY = 0f)
            addPath(pathData = addPathNodes("M240 0H0V300H240V0Z"), fill = SolidColor(Color(0xFFFFFFFF)))
            addGroup(translationX = 0f, translationY = 0f)
            addPath(pathData = addPathNodes("M180 240H60V120H180V240Z"), fill = SolidColor(Color(0xFF4B4646)))
            addPath(pathData = addPathNodes("M180 60H60V240H180V60ZM240 300H0V0H240V300Z"), fill = SolidColor(Color(0xFFF1ECEC)))
            clearGroup()
            clearGroup()
            clearGroup()
        }.build()
    }

    /** 位图图标的资源号；不是位图（矢量或没有素材）返回 0。 */
    fun bitmapRes(key: String): Int = when (key) {
        "zai" -> R.drawable.provider_logo_zai
        "start-plan" -> R.drawable.provider_logo_start_plan
        "moonshot-kimi" -> R.drawable.provider_logo_moonshot_kimi
        "minimax" -> R.drawable.provider_logo_minimax
        "deepseek" -> R.drawable.provider_logo_deepseek
        "alibaba-model-studio" -> R.drawable.provider_logo_alibaba_model_studio
        "xiaomi-mimo" -> R.drawable.provider_logo_xiaomi_mimo
        "openai" -> R.drawable.provider_logo_openai
        "anthropic" -> R.drawable.provider_logo_anthropic
        "xai" -> R.drawable.provider_logo_xai
        "tencent-cloud" -> R.drawable.provider_logo_tencent_cloud
        "volcengine" -> R.drawable.provider_logo_volcengine
        "stepfun" -> R.drawable.provider_logo_stepfun
        "siliconflow" -> R.drawable.provider_logo_siliconflow
        else -> 0
    }
}
