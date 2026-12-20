import Foundation
import Testing
@testable import UsageCore

@Suite struct UsageSnapshotStoreTests {
    private let summary = UsageSummary(
        total: 120,
        active1d: 7,
        active10d: 42,
        generatedAt: "2026-12-20T08:00:00Z"
    )

    private func makeDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("ZCodeUsageStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    @Test func roundTripsStateInsideProvidedDirectory() throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = UsageSnapshotStore(directoryURL: directory)
        let state = StoredUsageState(
            endpoint: "https://usage.example.com/v1/usage/summary",
            snapshot: UsageSnapshot(summary: summary, fetchedAt: Date(timeIntervalSince1970: 1_800_000_000)),
            lastAttemptAt: Date(timeIntervalSince1970: 1_800_000_060),
            lastError: "请求超时"
        )

        try store.save(state)

        #expect(try store.load() == state)
        #expect(
            try FileManager.default.contentsOfDirectory(atPath: directory.path)
                == [UsageSnapshotStore.stateFileName]
        )
    }

    @Test func missingFileReturnsEmptyState() throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = UsageSnapshotStore(directoryURL: directory)
        #expect(try store.load() == StoredUsageState())
    }

    @Test func unavailableContainerThrows() {
        let store = UsageSnapshotStore(directoryURL: nil)
        #expect(throws: UsageStoreError.unavailable) {
            _ = try store.load()
        }
        #expect(throws: UsageStoreError.unavailable) {
            try store.save(StoredUsageState())
        }
    }

    @Test func saveRestrictsDirectoryAndFilePermissions() throws {
        let base = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: base) }
        let directory = base.appendingPathComponent(UsageSnapshotStore.directoryName, isDirectory: true)
        let store = UsageSnapshotStore(directoryURL: directory)

        try store.save(StoredUsageState(endpoint: "https://usage.example.com/v1/usage/summary"))

        let directoryAttributes = try FileManager.default.attributesOfItem(atPath: directory.path)
        let fileAttributes = try FileManager.default.attributesOfItem(
            atPath: directory.appendingPathComponent(UsageSnapshotStore.stateFileName).path
        )
        #expect((directoryAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o700)
        #expect((fileAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
    }

    @Test func readKeyRoundTripsWithOwnerOnlyPermissions() throws {
        let base = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: base) }
        let directory = base.appendingPathComponent(UsageSnapshotStore.directoryName, isDirectory: true)
        let store = UsageSnapshotStore(directoryURL: directory)
        let key = "offline-\(UUID().uuidString)"

        try store.saveReadKey("  \(key)  ")

        #expect(try store.loadReadKey() == key)
        #expect(try store.load() == StoredUsageState())
        let fileURL = directory.appendingPathComponent(UsageReadKey.fileName)
        let directoryAttributes = try FileManager.default.attributesOfItem(atPath: directory.path)
        let fileAttributes = try FileManager.default.attributesOfItem(atPath: fileURL.path)
        #expect((directoryAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o700)
        #expect((fileAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect(try String(contentsOf: fileURL, encoding: .utf8) == key)
    }

    @Test func missingReadKeyReturnsNilAndBlankKeyIsRejected() throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = UsageSnapshotStore(directoryURL: directory)
        #expect(try store.loadReadKey() == nil)
        #expect(throws: UsageStoreError.invalidReadKey) {
            try store.saveReadKey(" \n\t ")
        }
        #expect(throws: UsageStoreError.invalidReadKey) {
            try store.saveReadKey("bad\r\nkey")
        }
    }

    @Test func readKeyOperationsOnUnavailableStoreThrow() {
        let store = UsageSnapshotStore(directoryURL: nil)
        #expect(throws: UsageStoreError.unavailable) {
            _ = try store.loadReadKey()
        }
        #expect(throws: UsageStoreError.unavailable) {
            try store.saveReadKey("offline-\(UUID().uuidString)")
        }
    }

    @Test func corruptStateFileThrowsUnavailable() throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent(UsageSnapshotStore.stateFileName)
        try Data("not-json".utf8).write(to: fileURL)
        let store = UsageSnapshotStore(directoryURL: directory)
        #expect(throws: UsageStoreError.unavailable) {
            _ = try store.load()
        }
    }
}
