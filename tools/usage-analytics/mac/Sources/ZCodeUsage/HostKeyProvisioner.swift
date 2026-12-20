import Foundation
import UsageCore

/// 承载 App 启动时把本机安全配置中的读取密钥同步到内嵌小组件的沙箱容器。
/// 只在内存里读取密钥并写到受限文件，不打印、不显示、不写日志。
enum HostKeyProvisioner {
    static func syncReadKeyToWidget() {
        guard let widgetBundleIdentifier = embeddedWidgetBundleIdentifier() else { return }
        _ = UsageKeyProvisioning.syncReadKeyToWidget(
            in: FileManager.default.homeDirectoryForCurrentUser,
            widgetBundleIdentifier: widgetBundleIdentifier
        )
    }

    private static func embeddedWidgetBundleIdentifier() -> String? {
        guard let pluginsURL = Bundle.main.builtInPlugInsURL else { return nil }
        let widgetURL = pluginsURL.appendingPathComponent("ZCodeUsageWidget.appex", isDirectory: true)
        return Bundle(url: widgetURL)?.bundleIdentifier
    }
}
