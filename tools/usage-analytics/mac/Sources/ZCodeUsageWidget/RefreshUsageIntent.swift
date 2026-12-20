import AppIntents
import UsageCore
import WidgetKit

/// 小组件上的“刷新”按钮：拉取 summary、写入小组件沙箱快照，再让 WidgetKit 重载 timeline。
struct RefreshUsageIntent: AppIntent {
    static let title: LocalizedStringResource = "刷新用量"
    static let openAppWhenRun = false
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        _ = await UsageWidgetService().refreshNow()
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
