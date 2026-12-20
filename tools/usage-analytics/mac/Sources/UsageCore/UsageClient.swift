import Foundation

public enum UsageClientError: LocalizedError, Equatable, Sendable {
    case missingReadKey
    case timedOut
    case offline
    case cannotConnect
    case httpStatus(Int)
    case invalidResponse
    case decoding
    case transport(String)

    public var errorDescription: String? {
        switch self {
        case .missingReadKey: return "未配置读取密钥"
        case .timedOut: return "请求超时"
        case .offline: return "网络不可用"
        case .cannotConnect: return "无法连接服务"
        case .httpStatus(let code): return "服务错误（HTTP \(code)）"
        case .invalidResponse: return "服务响应无效"
        case .decoding: return "数据格式错误"
        case .transport(let message): return message.isEmpty ? "请求失败" : "请求失败：\(message)"
        }
    }
}

/// 只通过 URLSession 请求 GET {endpoint}/v1/usage/summary；
/// 读取密钥只放在 Authorization: Bearer 请求头里，不进入 URL、日志或错误信息。
public struct UsageClient: Sendable {
    public typealias Fetcher = @Sendable (URL, String) async throws -> UsageSummary

    public let fetch: Fetcher

    public init(fetch: @escaping Fetcher) {
        self.fetch = fetch
    }

    public static let live = UsageClient(fetch: { url, readKey in
        try await Self.liveFetch(url, readKey: readKey)
    })

    static func ephemeralConfiguration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 15
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        return configuration
    }

    static func makeRequest(url: URL, readKey: String) -> URLRequest? {
        guard let authorization = UsageReadKey.authorizationValue(for: readKey) else {
            return nil
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(authorization, forHTTPHeaderField: UsageReadKey.authorizationHeader)
        return request
    }

    private static func liveFetch(_ url: URL, readKey: String) async throws -> UsageSummary {
        try await fetch(url, readKey: readKey, configuration: ephemeralConfiguration())
    }

    static func fetch(
        _ url: URL,
        readKey: String,
        configuration: URLSessionConfiguration
    ) async throws -> UsageSummary {
        guard let request = makeRequest(url: url, readKey: readKey) else {
            throw UsageClientError.missingReadKey
        }

        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            if error.code == .cancelled { throw CancellationError() }
            throw map(error)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw UsageClientError.transport(error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw UsageClientError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            throw UsageClientError.httpStatus(http.statusCode)
        }
        do {
            return try UsageSummary.decode(from: data)
        } catch {
            throw UsageClientError.decoding
        }
    }

    public static func map(_ error: URLError) -> UsageClientError {
        switch error.code {
        case .timedOut:
            return .timedOut
        case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
            return .offline
        case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed:
            return .cannotConnect
        default:
            return .transport(error.localizedDescription)
        }
    }
}
