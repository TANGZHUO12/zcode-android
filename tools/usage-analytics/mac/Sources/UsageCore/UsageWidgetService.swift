import Foundation

/// 小组件展示状态（也是 timeline entry 的数据）。
public enum WidgetUsageState: Equatable, Sendable {
    case unconfigured
    case placeholder
    case empty
    case ready(snapshot: UsageSnapshot, staleReason: String?)
    case failed(String)

    public var summary: UsageSummary? {
        if case .ready(let snapshot, _) = self {
            return snapshot.summary
        }
        return nil
    }
}

/// timeline 与刷新按钮共用的可测试逻辑：
/// - endpoint 为空或小组件容器内没有读取密钥：不发请求，返回 unconfigured。
/// - refreshIfNeeded：距上次尝试不足 30 分钟时只读本地快照；到点才请求并保存。
/// - refreshNow：按钮立即请求并保存，不受 30 分钟节流限制。
/// - 读取密钥只随请求传给 client，不写入快照、状态描述或错误信息。
public struct UsageWidgetService: Sendable {
    public static let storageUnavailableMessage = "快照存储不可用"

    private let endpoint: URL?
    private let client: UsageClient
    private let store: UsageSnapshotStore
    private let now: @Sendable () -> Date
    private let refreshInterval: TimeInterval

    public init(
        endpoint: URL? = UsageConfig.summaryURL,
        client: UsageClient = .live,
        store: UsageSnapshotStore = .widgetLocal(),
        now: @escaping @Sendable () -> Date = { Date() },
        refreshInterval: TimeInterval = UsageConfig.refreshInterval
    ) {
        self.endpoint = endpoint
        self.client = client
        self.store = store
        self.now = now
        self.refreshInterval = refreshInterval
    }

    /// timeline 生成/重载入口：首次或到 30 分钟才请求，否则直接展示本地快照。
    public func refreshIfNeeded() async -> WidgetUsageState {
        guard let endpoint else { return .unconfigured }
        let readKey: String
        switch loadReadKey() {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(nil):
            return .unconfigured
        case .success(.some(let value)):
            readKey = value
        }

        let endpointString = endpoint.absoluteString
        let stored: StoredUsageState
        switch loadStored(for: endpointString) {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(let value):
            stored = value
        }

        let current = now()
        if let lastAttemptAt = stored.lastAttemptAt,
           current.timeIntervalSince(lastAttemptAt) < refreshInterval {
            return state(from: stored)
        }
        return await fetchAndStore(
            endpoint: endpoint,
            endpointString: endpointString,
            readKey: readKey,
            previous: stored,
            attemptAt: current
        )
    }

    /// 刷新按钮：立即请求并写入本地快照。
    public func refreshNow() async -> WidgetUsageState {
        guard let endpoint else { return .unconfigured }
        let readKey: String
        switch loadReadKey() {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(nil):
            return .unconfigured
        case .success(.some(let value)):
            readKey = value
        }

        let endpointString = endpoint.absoluteString
        let stored: StoredUsageState
        switch loadStored(for: endpointString) {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(let value):
            stored = value
        }
        return await fetchAndStore(
            endpoint: endpoint,
            endpointString: endpointString,
            readKey: readKey,
            previous: stored,
            attemptAt: now()
        )
    }

    /// 不联网，只读取本地快照（用于 widget gallery 的 snapshot）。
    public func cachedState() -> WidgetUsageState {
        guard let endpoint else { return .unconfigured }
        switch loadReadKey() {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(nil):
            return .unconfigured
        case .success:
            break
        }

        switch loadStored(for: endpoint.absoluteString) {
        case .failure:
            return .failed(Self.storageUnavailableMessage)
        case .success(let stored):
            return state(from: stored)
        }
    }

    private func loadReadKey() -> Result<String?, UsageStoreError> {
        do {
            return .success(try store.loadReadKey())
        } catch {
            return .failure(.unavailable)
        }
    }

    private func loadStored(for endpointString: String) -> Result<StoredUsageState, UsageStoreError> {
        do {
            let stored = try store.load()
            if stored.endpoint == endpointString {
                return .success(stored)
            }
            return .success(StoredUsageState(endpoint: endpointString))
        } catch {
            return .failure(.unavailable)
        }
    }

    private func state(from stored: StoredUsageState) -> WidgetUsageState {
        if let snapshot = stored.snapshot {
            return .ready(snapshot: snapshot, staleReason: stored.lastError)
        }
        if let lastError = stored.lastError {
            return .failed(lastError)
        }
        return .empty
    }

    private func fetchAndStore(
        endpoint: URL,
        endpointString: String,
        readKey: String,
        previous: StoredUsageState,
        attemptAt: Date
    ) async -> WidgetUsageState {
        do {
            let summary = try await client.fetch(endpoint, readKey)
            let snapshot = UsageSnapshot(summary: summary, fetchedAt: attemptAt)
            let next = StoredUsageState(
                endpoint: endpointString,
                snapshot: snapshot,
                lastAttemptAt: attemptAt,
                lastError: nil
            )
            do {
                try store.save(next)
            } catch {
                return .failed(Self.storageUnavailableMessage)
            }
            return .ready(snapshot: snapshot, staleReason: nil)
        } catch is CancellationError {
            return state(from: previous)
        } catch {
            let message = Self.message(for: error)
            let next = StoredUsageState(
                endpoint: endpointString,
                snapshot: previous.snapshot,
                lastAttemptAt: attemptAt,
                lastError: message
            )
            do {
                try store.save(next)
            } catch {
                return .failed(Self.storageUnavailableMessage)
            }
            return state(from: next)
        }
    }

    private static func message(for error: Error) -> String {
        if let error = error as? UsageClientError {
            return error.errorDescription ?? "请求失败"
        }
        return error.localizedDescription
    }
}
