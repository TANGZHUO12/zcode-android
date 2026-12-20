import Foundation

public enum UsageConfig {
    /// 承载 App 和桌面小组件共用的显示名；内部 target、bundle ID 与存储路径不改。
    public static let displayName = "涂鸦Zcode用户统计"

    /// 主会话部署后只需修改这里：填写服务根地址，可带路径前缀（例如 "https://usage.example.com/usage-api"）。
    /// 不要包含 /v1/usage/summary。留空或只有空白时不发起任何请求，界面显示“未配置”。
    public static let baseURL = "https://zcode-usage-d2gv8o9eb3eea6dbb.service.tcloudbase.com/usage-api"

    public static let summaryPath = "/v1/usage/summary"

    /// 自动刷新间隔：30 分钟。WidgetKit 按此安排下一次 timeline，系统可能略有延后。
    public static let refreshInterval: TimeInterval = 30 * 60

    public static var summaryURL: URL? {
        summaryURL(from: baseURL)
    }

    public static func summaryURL(from rawBaseURL: String) -> URL? {
        let trimmed = rawBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              var components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = components.host, !host.isEmpty
        else { return nil }

        var basePath = components.path
        while basePath.hasSuffix("/") {
            basePath.removeLast()
        }
        components.path = basePath.hasSuffix(summaryPath) ? basePath : basePath + summaryPath
        components.query = nil
        components.fragment = nil
        return components.url
    }

    public static func nextRefreshDate(after date: Date) -> Date {
        date.addingTimeInterval(refreshInterval)
    }
}
