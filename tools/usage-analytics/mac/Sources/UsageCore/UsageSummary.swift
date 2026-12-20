import Foundation

public struct UsageSummary: Codable, Equatable, Sendable {
    public let total: Int
    public let active1d: Int
    public let active10d: Int
    public let generatedAt: String

    public init(total: Int, active1d: Int, active10d: Int, generatedAt: String) {
        self.total = total
        self.active1d = active1d
        self.active10d = active10d
        self.generatedAt = generatedAt
    }

    public static func decode(from data: Data) throws -> UsageSummary {
        try JSONDecoder().decode(UsageSummary.self, from: data)
    }

    /// 把服务端 generatedAt 显示为本地日期时间；无法解析时原样保留。
    public var generatedAtText: String {
        Self.formatGeneratedAt(generatedAt)
    }

    public static func formatGeneratedAt(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "—" }

        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = formatter.date(from: trimmed) ?? {
            formatter.formatOptions = [.withInternetDateTime]
            return formatter.date(from: trimmed)
        }()
        guard let date else { return trimmed }
        return date.formatted(date: .numeric, time: .shortened)
    }
}
