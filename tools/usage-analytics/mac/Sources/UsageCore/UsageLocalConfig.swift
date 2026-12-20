import Foundation

/// 承载 App 读取的本机安全配置（~/Library/Application Support/ZCodeUsage/config.json，0600）。
/// 只保存读取密钥；endpoint 仍集中在 UsageConfig.baseURL，密钥不写入源码或快照。
public struct UsageLocalConfig: Codable, Equatable, Sendable {
    public static let fileName = "config.json"

    public var readKey: String?

    public init(readKey: String? = nil) {
        self.readKey = readKey
    }

    public var normalizedReadKey: String? {
        UsageReadKey.normalize(readKey)
    }

    public static func load(fromFile url: URL) -> UsageLocalConfig? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(UsageLocalConfig.self, from: data)
    }
}

public enum UsageReadKey {
    public static let fileName = "read-key"
    public static let authorizationHeader = "Authorization"

    /// 去掉首尾空白并拒绝空值或控制字符（含 CR/LF），避免空密钥请求或请求头注入。
    public static func normalize(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let hasControlCharacter = trimmed.unicodeScalars.contains { scalar in
            scalar.value < 0x20 || scalar.value == 0x7F
        }
        return hasControlCharacter ? nil : trimmed
    }

    public static func authorizationValue(for raw: String?) -> String? {
        guard let key = normalize(raw) else { return nil }
        return "Bearer \(key)"
    }
}


/// 承载 App 把本机安全配置里的读取密钥同步到小组件自己的沙箱容器。
/// 快照与密钥分开存放：config.json/read-key 永远不会进入 usage-state.json。
public enum UsageKeyProvisioning {
    public static func localConfigURL(in homeDirectory: URL) -> URL {
        homeDirectory
            .appendingPathComponent("Library/Application Support", isDirectory: true)
            .appendingPathComponent(UsageSnapshotStore.directoryName, isDirectory: true)
            .appendingPathComponent(UsageLocalConfig.fileName, isDirectory: false)
    }

    public static func widgetStoreDirectory(in homeDirectory: URL, widgetBundleIdentifier: String) -> URL {
        homeDirectory
            .appendingPathComponent("Library/Containers", isDirectory: true)
            .appendingPathComponent(widgetBundleIdentifier, isDirectory: true)
            .appendingPathComponent("Data", isDirectory: true)
            .appendingPathComponent("Library/Application Support", isDirectory: true)
            .appendingPathComponent(UsageSnapshotStore.directoryName, isDirectory: true)
    }

    /// 读取 config.json 并把 readKey 写入小组件容器；没有/空白/非法密钥时不写任何东西。
    @discardableResult
    public static func syncReadKeyToWidget(in homeDirectory: URL, widgetBundleIdentifier: String) -> Bool {
        let configURL = localConfigURL(in: homeDirectory)
        guard let config = UsageLocalConfig.load(fromFile: configURL),
              let readKey = config.normalizedReadKey
        else { return false }

        let store = UsageSnapshotStore(
            directoryURL: widgetStoreDirectory(in: homeDirectory, widgetBundleIdentifier: widgetBundleIdentifier)
        )
        do {
            try store.saveReadKey(readKey)
            return true
        } catch {
            return false
        }
    }
}
