import Foundation

public struct UsageSnapshot: Codable, Equatable, Sendable {
    public let summary: UsageSummary
    public let fetchedAt: Date

    public init(summary: UsageSummary, fetchedAt: Date) {
        self.summary = summary
        self.fetchedAt = fetchedAt
    }
}

public struct StoredUsageState: Codable, Equatable, Sendable {
    public var endpoint: String
    public var snapshot: UsageSnapshot?
    public var lastAttemptAt: Date?
    public var lastError: String?

    public init(
        endpoint: String = "",
        snapshot: UsageSnapshot? = nil,
        lastAttemptAt: Date? = nil,
        lastError: String? = nil
    ) {
        self.endpoint = endpoint
        self.snapshot = snapshot
        self.lastAttemptAt = lastAttemptAt
        self.lastError = lastError
    }
}

public enum UsageStoreError: Error, Equatable, Sendable {
    case unavailable
    case invalidReadKey
}

/// 小组件快照与读取密钥拷贝只存放在小组件自己的 App Sandbox 容器内
/// （Application Support/ZCodeUsage）。刷新按钮 AppIntent 与 timeline 都在同一扩展中运行，
/// 因此不需要 App Group，也不读写容器外的任何约定路径。
public struct UsageSnapshotStore: Sendable {
    public static let stateFileName = "usage-state.json"
    public static let directoryName = "ZCodeUsage"

    private let directoryURL: URL?

    public init(directoryURL: URL?) {
        self.directoryURL = directoryURL
    }

    /// 沙箱内解析到 ~/Library/Containers/<widget-bundle-id>/Data/Library/Application Support/ZCodeUsage。
    public static func widgetLocal() -> UsageSnapshotStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        return UsageSnapshotStore(directoryURL: base?.appendingPathComponent(directoryName, isDirectory: true))
    }

    public func load() throws -> StoredUsageState {
        guard let directoryURL else { throw UsageStoreError.unavailable }
        let fileURL = directoryURL.appendingPathComponent(Self.stateFileName, isDirectory: false)
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            return StoredUsageState()
        }
        do {
            let data = try Data(contentsOf: fileURL)
            return try JSONDecoder().decode(StoredUsageState.self, from: data)
        } catch {
            throw UsageStoreError.unavailable
        }
    }

    public func save(_ state: StoredUsageState) throws {
        guard let directoryURL else { throw UsageStoreError.unavailable }
        let fileManager = FileManager.default
        let fileURL = directoryURL.appendingPathComponent(Self.stateFileName, isDirectory: false)
        do {
            try prepareDirectory(fileManager)
            let data = try JSONEncoder().encode(state)
            try data.write(to: fileURL, options: .atomic)
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        } catch {
            throw UsageStoreError.unavailable
        }
    }

    /// 读取承载 App 同步到小组件容器里的读取密钥；文件不存在或空白返回 nil。
    public func loadReadKey() throws -> String? {
        guard let directoryURL else { throw UsageStoreError.unavailable }
        let fileURL = directoryURL.appendingPathComponent(UsageReadKey.fileName, isDirectory: false)
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            return nil
        }
        do {
            let data = try Data(contentsOf: fileURL)
            guard let raw = String(data: data, encoding: .utf8) else {
                throw UsageStoreError.unavailable
            }
            return UsageReadKey.normalize(raw)
        } catch let error as UsageStoreError {
            throw error
        } catch {
            throw UsageStoreError.unavailable
        }
    }

    public func saveReadKey(_ raw: String) throws {
        guard let directoryURL else { throw UsageStoreError.unavailable }
        guard let readKey = UsageReadKey.normalize(raw) else {
            throw UsageStoreError.invalidReadKey
        }
        let fileManager = FileManager.default
        let fileURL = directoryURL.appendingPathComponent(UsageReadKey.fileName, isDirectory: false)
        do {
            try prepareDirectory(fileManager)
            try Data(readKey.utf8).write(to: fileURL, options: .atomic)
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        } catch {
            throw UsageStoreError.unavailable
        }
    }

    private func prepareDirectory(_ fileManager: FileManager) throws {
        guard let directoryURL else { throw UsageStoreError.unavailable }
        try fileManager.createDirectory(
            at: directoryURL,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directoryURL.path)
    }
}
