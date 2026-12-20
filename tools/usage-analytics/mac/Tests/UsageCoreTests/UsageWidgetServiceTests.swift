import Foundation
import Testing
@testable import UsageCore

@Suite struct UsageWidgetServiceTests {
    private let endpoint = URL(string: "https://usage.example.invalid/v1/usage/summary")!
    private let fixedNow = Date(timeIntervalSince1970: 1_800_000_000)
    private let readKey = "offline-probe-\(UUID().uuidString)"
    private let summary = UsageSummary(
        total: 120,
        active1d: 7,
        active10d: 42,
        generatedAt: "2026-12-20T08:00:00Z"
    )
    private let refreshed = UsageSummary(
        total: 150,
        active1d: 9,
        active10d: 48,
        generatedAt: "2026-12-20T08:30:00Z"
    )

    private struct RecordedRequest: Equatable, Sendable {
        let url: URL
        let readKey: String
    }

    private actor FetchQueue {
        private var results: [Result<UsageSummary, UsageClientError>]
        private(set) var requests: [RecordedRequest] = []

        init(_ results: [Result<UsageSummary, UsageClientError>]) {
            self.results = results
        }

        func next(for url: URL, readKey: String) async throws -> UsageSummary {
            requests.append(RecordedRequest(url: url, readKey: readKey))
            guard !results.isEmpty else {
                throw UsageClientError.transport("unexpected request")
            }
            return try results.removeFirst().get()
        }

        var count: Int { requests.count }
    }

    private func makeStore(includeKey: Bool = true) throws -> (store: UsageSnapshotStore, directory: URL) {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("ZCodeUsageServiceTests-\(UUID().uuidString)", isDirectory: true)
        let store = UsageSnapshotStore(directoryURL: directory)
        if includeKey {
            try store.saveReadKey(readKey)
        } else {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        return (store, directory)
    }

    private func client(_ queue: FetchQueue) -> UsageClient {
        UsageClient { url, readKey in
            try await queue.next(for: url, readKey: readKey)
        }
    }

    private func makeService(
        store: UsageSnapshotStore,
        client: UsageClient,
        endpoint overrideEndpoint: URL? = nil,
        now: Date? = nil
    ) -> UsageWidgetService {
        let target = overrideEndpoint ?? endpoint
        let date = now ?? fixedNow
        return UsageWidgetService(endpoint: target, client: client, store: store, now: { date })
    }

    @discardableResult
    private func seed(
        _ store: UsageSnapshotStore,
        summary seededSummary: UsageSummary? = nil,
        fetchedAt: Date?,
        lastAttemptAt: Date?,
        lastError: String? = nil,
        endpoint overrideEndpoint: URL? = nil
    ) throws -> UsageSnapshot? {
        var state = StoredUsageState(endpoint: (overrideEndpoint ?? endpoint).absoluteString)
        state.lastAttemptAt = lastAttemptAt
        state.lastError = lastError
        if let fetchedAt {
            let snapshot = UsageSnapshot(summary: seededSummary ?? summary, fetchedAt: fetchedAt)
            state.snapshot = snapshot
            try store.save(state)
            return snapshot
        }
        try store.save(state)
        return nil
    }

    @Test func blankEndpointIsUnconfiguredAndNeverRequests() async {
        let queue = FetchQueue([.success(summary)])
        let date = fixedNow
        let service = UsageWidgetService(
            endpoint: nil,
            client: client(queue),
            store: UsageSnapshotStore(directoryURL: nil),
            now: { date }
        )

        #expect(service.cachedState() == .unconfigured)
        let timeline = await service.refreshIfNeeded()
        let button = await service.refreshNow()
        #expect(timeline == .unconfigured)
        #expect(button == .unconfigured)
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func missingReadKeyIsUnconfiguredAndNeverRequests() async throws {
        let (store, directory) = try makeStore(includeKey: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let queue = FetchQueue([.success(summary)])
        let service = makeService(store: store, client: client(queue))

        #expect(service.cachedState() == .unconfigured)
        let timeline = await service.refreshIfNeeded()
        let button = await service.refreshNow()
        #expect(timeline == .unconfigured)
        #expect(button == .unconfigured)
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func unusedBlankReadKeyFileIsUnconfiguredAndNeverRequests() async throws {
        let (store, directory) = try makeStore(includeKey: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let keyURL = directory.appendingPathComponent(UsageReadKey.fileName)
        try Data(" \n\t ".utf8).write(to: keyURL)
        let queue = FetchQueue([.success(summary)])
        let service = makeService(store: store, client: client(queue))

        let timeline = await service.refreshIfNeeded()

        #expect(timeline == .unconfigured)
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func missingReadKeyHidesExistingSnapshotAndNeverRequests() async throws {
        let (store, directory) = try makeStore(includeKey: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        try seed(store, fetchedAt: fixedNow, lastAttemptAt: fixedNow)
        let queue = FetchQueue([.success(summary)])
        let service = makeService(store: store, client: client(queue))

        #expect(service.cachedState() == .unconfigured)
        let timeline = await service.refreshIfNeeded()
        let button = await service.refreshNow()
        #expect(timeline == .unconfigured)
        #expect(button == .unconfigured)
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func initialTimelineFetchPersistsSnapshotAndReturnsReady() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let queue = FetchQueue([.success(summary)])
        let service = makeService(store: store, client: client(queue))
        let expected = UsageSnapshot(summary: summary, fetchedAt: fixedNow)

        let state = await service.refreshIfNeeded()

        #expect(state == .ready(snapshot: expected, staleReason: nil))
        #expect(state.summary == summary)
        let requests = await queue.requests
        #expect(requests == [RecordedRequest(url: endpoint, readKey: readKey)])
        let stored = try store.load()
        #expect(stored.endpoint == endpoint.absoluteString)
        #expect(stored.snapshot == expected)
        #expect(stored.lastAttemptAt == fixedNow)
        #expect(stored.lastError == nil)
        #expect(service.cachedState() == .ready(snapshot: expected, staleReason: nil))
    }

    @Test func timelineUsesSnapshotWithoutRequestWithinThirtyMinutes() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let seeded = try seed(
            store,
            fetchedAt: fixedNow.addingTimeInterval(-29 * 60),
            lastAttemptAt: fixedNow.addingTimeInterval(-29 * 60)
        )
        let oldSnapshot = try #require(seeded)
        let queue = FetchQueue([])
        let service = makeService(store: store, client: client(queue))

        let state = await service.refreshIfNeeded()

        #expect(state == .ready(snapshot: oldSnapshot, staleReason: nil))
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func timelineRefreshesAndSavesAtThirtyMinutes() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        try seed(
            store,
            fetchedAt: fixedNow.addingTimeInterval(-30 * 60),
            lastAttemptAt: fixedNow.addingTimeInterval(-30 * 60)
        )
        let queue = FetchQueue([.success(refreshed)])
        let service = makeService(store: store, client: client(queue))
        let expected = UsageSnapshot(summary: refreshed, fetchedAt: fixedNow)

        let state = await service.refreshIfNeeded()

        #expect(state == .ready(snapshot: expected, staleReason: nil))
        let requests = await queue.requests
        #expect(requests == [RecordedRequest(url: endpoint, readKey: readKey)])
        let stored = try store.load()
        #expect(stored.snapshot == expected)
        #expect(stored.lastAttemptAt == fixedNow)
        #expect(stored.lastError == nil)
    }

    @Test func failedTimelineKeepsSnapshotReportsStaleAndDoesNotRetryImmediately() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let seeded = try seed(
            store,
            fetchedAt: fixedNow.addingTimeInterval(-60 * 60),
            lastAttemptAt: fixedNow.addingTimeInterval(-60 * 60)
        )
        let oldSnapshot = try #require(seeded)
        let queue = FetchQueue([.failure(.timedOut)])
        let service = makeService(store: store, client: client(queue))

        let state = await service.refreshIfNeeded()

        #expect(state == .ready(snapshot: oldSnapshot, staleReason: "请求超时"))
        let countAfterRefresh = await queue.count
        #expect(countAfterRefresh == 1)
        let stored = try store.load()
        #expect(stored.snapshot == oldSnapshot)
        #expect(stored.lastError == "请求超时")
        #expect(stored.lastAttemptAt == fixedNow)
        #expect(service.cachedState() == .ready(snapshot: oldSnapshot, staleReason: "请求超时"))

        let afterReload = await service.refreshIfNeeded()
        #expect(afterReload == .ready(snapshot: oldSnapshot, staleReason: "请求超时"))
        let countAfterReload = await queue.count
        #expect(countAfterReload == 1)
    }

    @Test func failedInitialTimelinePersistsErrorAndShowsFailure() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let queue = FetchQueue([.failure(.offline)])
        let service = makeService(store: store, client: client(queue))

        let state = await service.refreshIfNeeded()

        #expect(state == .failed("网络不可用"))
        let stored = try store.load()
        #expect(stored.snapshot == nil)
        #expect(stored.lastError == "网络不可用")
        #expect(stored.lastAttemptAt == fixedNow)
        #expect(service.cachedState() == .failed("网络不可用"))
        let count = await queue.count
        #expect(count == 1)
    }

    @Test func manualRefreshBypassesFreshnessGateAndClearsStaleError() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        try seed(
            store,
            fetchedAt: fixedNow.addingTimeInterval(-60),
            lastAttemptAt: fixedNow.addingTimeInterval(-60),
            lastError: "请求超时"
        )
        let queue = FetchQueue([.success(refreshed)])
        let service = makeService(store: store, client: client(queue))
        let expected = UsageSnapshot(summary: refreshed, fetchedAt: fixedNow)

        let state = await service.refreshNow()

        #expect(state == .ready(snapshot: expected, staleReason: nil))
        let requests = await queue.requests
        #expect(requests == [RecordedRequest(url: endpoint, readKey: readKey)])
        let stored = try store.load()
        #expect(stored.snapshot == expected)
        #expect(stored.lastError == nil)
        #expect(stored.lastAttemptAt == fixedNow)
    }

    @Test func snapshotAndFailureStateNeverContainReadKey() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let queue = FetchQueue([.success(summary), .failure(.httpStatus(401))])
        let service = makeService(store: store, client: client(queue))
        let stateURL = directory.appendingPathComponent(UsageSnapshotStore.stateFileName)

        let first = await service.refreshNow()
        #expect(first == .ready(snapshot: UsageSnapshot(summary: summary, fetchedAt: fixedNow), staleReason: nil))
        let rawAfterSuccess = try String(contentsOf: stateURL, encoding: .utf8)
        #expect(!rawAfterSuccess.contains(readKey))
        #expect(!rawAfterSuccess.contains("Bearer"))
        #expect(!rawAfterSuccess.contains(UsageReadKey.authorizationHeader))

        let second = await service.refreshNow()
        #expect(second == .ready(snapshot: UsageSnapshot(summary: summary, fetchedAt: fixedNow), staleReason: "服务错误（HTTP 401）"))
        let rawAfterFailure = try String(contentsOf: stateURL, encoding: .utf8)
        #expect(!rawAfterFailure.contains(readKey))
        #expect(!rawAfterFailure.contains("Bearer"))
        #expect(!String(describing: second).contains(readKey))
    }

    @Test func endpointChangeIgnoresOldSnapshotUntilNewFetch() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let oldEndpoint = URL(string: "https://old.example.invalid/v1/usage/summary")!
        try seed(
            store,
            fetchedAt: fixedNow.addingTimeInterval(-60),
            lastAttemptAt: fixedNow.addingTimeInterval(-60),
            endpoint: oldEndpoint
        )
        let queue = FetchQueue([.success(refreshed)])
        let service = makeService(store: store, client: client(queue))

        #expect(service.cachedState() == .empty)
        let state = await service.refreshIfNeeded()

        #expect(state == .ready(snapshot: UsageSnapshot(summary: refreshed, fetchedAt: fixedNow), staleReason: nil))
        let requests = await queue.requests
        #expect(requests == [RecordedRequest(url: endpoint, readKey: readKey)])
        let stored = try store.load()
        #expect(stored.endpoint == endpoint.absoluteString)
    }

    @Test func unavailableSnapshotStoreFailsWithoutRequest() async {
        let queue = FetchQueue([.success(summary)])
        let date = fixedNow
        let service = UsageWidgetService(
            endpoint: endpoint,
            client: client(queue),
            store: UsageSnapshotStore(directoryURL: nil),
            now: { date }
        )
        let expected = WidgetUsageState.failed("快照存储不可用")

        #expect(service.cachedState() == expected)
        let timeline = await service.refreshIfNeeded()
        let button = await service.refreshNow()
        #expect(timeline == expected)
        #expect(button == expected)
        let count = await queue.count
        #expect(count == 0)
    }

    @Test func corruptSnapshotStateFailsWithoutRequest() async throws {
        let (store, directory) = try makeStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data("not-json".utf8).write(
            to: directory.appendingPathComponent(UsageSnapshotStore.stateFileName)
        )
        let queue = FetchQueue([.success(summary)])
        let service = makeService(store: store, client: client(queue))

        let state = await service.refreshIfNeeded()

        #expect(state == .failed("快照存储不可用"))
        let count = await queue.count
        #expect(count == 0)
    }
}
