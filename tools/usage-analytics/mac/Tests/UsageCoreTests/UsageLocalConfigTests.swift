import Foundation
import Testing
@testable import UsageCore

@Suite struct UsageLocalConfigTests {
    private func makeHome() throws -> URL {
        let home = FileManager.default.temporaryDirectory
            .appendingPathComponent("ZCodeUsageHomeTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        return home
    }

    private func writeConfig(_ config: UsageLocalConfig, home: URL) throws -> URL {
        let url = UsageKeyProvisioning.localConfigURL(in: home)
        let fm = FileManager.default
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(config)
        try data.write(to: url, options: .atomic)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        return url
    }

    @Test func syncsLocalConfigReadKeyIntoWidgetContainerOnly() throws {
        let home = try makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let key = "offline-\(UUID().uuidString)"
        try writeConfig(UsageLocalConfig(readKey: "  \(key) "), home: home)

        let synced = UsageKeyProvisioning.syncReadKeyToWidget(
            in: home,
            widgetBundleIdentifier: "local.zcode.usage.widget"
        )

        #expect(synced)
        let widgetDirectory = UsageKeyProvisioning.widgetStoreDirectory(
            in: home,
            widgetBundleIdentifier: "local.zcode.usage.widget"
        )
        let store = UsageSnapshotStore(directoryURL: widgetDirectory)
        #expect(try store.loadReadKey() == key)
        #expect(try store.load() == StoredUsageState())
        let keyURL = widgetDirectory.appendingPathComponent(UsageReadKey.fileName)
        let attributes = try FileManager.default.attributesOfItem(atPath: keyURL.path)
        #expect((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect(
            try FileManager.default.contentsOfDirectory(atPath: widgetDirectory.path)
                == [UsageReadKey.fileName]
        )
    }

    @Test func missingOrInvalidLocalConfigDoesNotCreateWidgetKey() throws {
        let home = try makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let widgetDirectory = UsageKeyProvisioning.widgetStoreDirectory(
            in: home,
            widgetBundleIdentifier: "local.zcode.usage.widget"
        )

        #expect(
            !UsageKeyProvisioning.syncReadKeyToWidget(
                in: home,
                widgetBundleIdentifier: "local.zcode.usage.widget"
            )
        )
        #expect(!FileManager.default.fileExists(atPath: widgetDirectory.path))

        try writeConfig(UsageLocalConfig(readKey: "  \n "), home: home)
        #expect(
            !UsageKeyProvisioning.syncReadKeyToWidget(
                in: home,
                widgetBundleIdentifier: "local.zcode.usage.widget"
            )
        )
        #expect(!FileManager.default.fileExists(atPath: widgetDirectory.path))
    }

    @Test func localConfigLoadsAndNormalizesReadKey() throws {
        let home = try makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let key = "offline-\(UUID().uuidString)"
        let url = try writeConfig(UsageLocalConfig(readKey: key), home: home)
        let loaded = UsageLocalConfig.load(fromFile: url)
        #expect(loaded?.normalizedReadKey == key)
        #expect(UsageLocalConfig.load(fromFile: home.appendingPathComponent("missing.json")) == nil)
    }
}
