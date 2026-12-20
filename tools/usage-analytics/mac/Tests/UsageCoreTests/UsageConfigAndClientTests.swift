import Foundation
import Testing
@testable import UsageCore

private final class StubURLProtocol: URLProtocol {
    private struct Stub {
        let statusCode: Int
        let body: Data
    }

    private static let lock = NSLock()
    private static var stub = Stub(statusCode: 200, body: Data())
    private static var capturedRequest: URLRequest?

    static func install(statusCode: Int, body: String) {
        lock.lock()
        defer { lock.unlock() }
        stub = Stub(statusCode: statusCode, body: Data(body.utf8))
        capturedRequest = nil
    }

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return capturedRequest
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.capturedRequest = request
        let stub = Self.stub
        Self.lock.unlock()

        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: stub.statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: stub.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@Suite(.serialized) struct UsageConfigAndClientTests {
    @Test func blankEndpointIsUnconfigured() {
        #expect(UsageConfig.summaryURL(from: "") == nil)
        #expect(UsageConfig.summaryURL(from: " \n\t ") == nil)
    }

    @Test func buildsSummaryURLFromServerOrigin() {
        #expect(
            UsageConfig.summaryURL(from: "https://usage.example.com")?.absoluteString
                == "https://usage.example.com/v1/usage/summary"
        )
        #expect(
            UsageConfig.summaryURL(from: "  https://usage.example.com/  ")?.absoluteString
                == "https://usage.example.com/v1/usage/summary"
        )
        #expect(
            UsageConfig.summaryURL(from: "https://usage.example.com/usage-api")?.absoluteString
                == "https://usage.example.com/usage-api/v1/usage/summary"
        )
        #expect(
            UsageConfig.summaryURL(from: "https://usage.example.com/usage-api/")?.absoluteString
                == "https://usage.example.com/usage-api/v1/usage/summary"
        )
        #expect(
            UsageConfig.summaryURL(from: "https://usage.example.com:8443/base?ignored=1#frag")?.absoluteString
                == "https://usage.example.com:8443/base/v1/usage/summary"
        )
        #expect(
            UsageConfig.summaryURL(from: "https://usage.example.com/usage-api/v1/usage/summary")?.absoluteString
                == "https://usage.example.com/usage-api/v1/usage/summary"
        )
    }

    @Test func rejectsNonHTTPOrHostlessValues() {
        #expect(UsageConfig.summaryURL(from: "usage.example.com") == nil)
        #expect(UsageConfig.summaryURL(from: "ftp://usage.example.com") == nil)
        #expect(UsageConfig.summaryURL(from: "https://") == nil)
        #expect(UsageConfig.summaryURL(from: "not a url") == nil)
    }

    @Test func displayNameMatchesTheHostAppAndWidget() {
        #expect(UsageConfig.displayName == "涂鸦Zcode用户统计")
    }

    @Test func refreshIntervalIsThirtyMinutes() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(UsageConfig.refreshInterval == 30 * 60)
        #expect(UsageConfig.nextRefreshDate(after: date) == date.addingTimeInterval(30 * 60))
    }

    @Test func normalizesReadKeyAndRejectsEmptyOrControlCharacters() {
        let key = "offline-\(UUID().uuidString)"
        #expect(UsageReadKey.normalize(nil) == nil)
        #expect(UsageReadKey.normalize("") == nil)
        #expect(UsageReadKey.normalize(" \n\t ") == nil)
        #expect(UsageReadKey.normalize("  \(key) \n") == key)
        #expect(UsageReadKey.normalize("bad\r\nkey") == nil)
        #expect(UsageReadKey.normalize("bad\tkey") == nil)
        #expect(UsageReadKey.authorizationValue(for: key) == "Bearer \(key)")
        #expect(UsageReadKey.authorizationValue(for: "  ") == nil)
    }

    @Test func ephemeralConfigurationUsesReasonableTimeouts() {
        let configuration = UsageClient.ephemeralConfiguration()
        #expect(configuration.timeoutIntervalForRequest == 10)
        #expect(configuration.timeoutIntervalForResource == 15)
        #expect(configuration.requestCachePolicy == .reloadIgnoringLocalCacheData)
    }

    @Test func liveRequestCarriesBearerAuthorizationAndKeepsKeyOutOfURL() async throws {
        let key = "offline-\(UUID().uuidString)"
        let body = #"{"total":12,"active1d":3,"active10d":9,"generatedAt":"2026-12-20T08:30:00Z"}"#
        StubURLProtocol.install(statusCode: 200, body: body)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        let url = URL(string: "https://usage.example.invalid/v1/usage/summary")!

        let summary = try await UsageClient.fetch(url, readKey: key, configuration: configuration)

        #expect(
            summary == UsageSummary(
                total: 12,
                active1d: 3,
                active10d: 9,
                generatedAt: "2026-12-20T08:30:00Z"
            )
        )
        let request = try #require(StubURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == url.absoluteString)
        #expect(request.url?.absoluteString.contains(key) == false)
        #expect(request.value(forHTTPHeaderField: UsageReadKey.authorizationHeader) == "Bearer \(key)")
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
    }

    @Test func missingReadKeyDoesNotStartRequest() async {
        let key = ""
        StubURLProtocol.install(statusCode: 200, body: "{}")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        let url = URL(string: "https://usage.example.invalid/v1/usage/summary")!

        do {
            _ = try await UsageClient.fetch(url, readKey: key, configuration: configuration)
            Issue.record("Expected missingReadKey")
        } catch let error as UsageClientError {
            #expect(error == .missingReadKey)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
        #expect(StubURLProtocol.lastRequest == nil)
        #expect(UsageClientError.missingReadKey.errorDescription == "未配置读取密钥")
    }

    @Test func httpErrorDoesNotLeakReadKey() async {
        let key = "offline-\(UUID().uuidString)"
        StubURLProtocol.install(statusCode: 401, body: #"{"error":"unauthorized"}"#)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        let url = URL(string: "https://usage.example.invalid/v1/usage/summary")!

        do {
            _ = try await UsageClient.fetch(url, readKey: key, configuration: configuration)
            Issue.record("Expected httpStatus(401)")
        } catch let error as UsageClientError {
            #expect(error == .httpStatus(401))
            let message = error.errorDescription ?? ""
            #expect(message == "服务错误（HTTP 401）")
            #expect(!message.contains(key))
            #expect(!message.contains("Bearer"))
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test func mapsErrorsToShortUserMessages() {
        #expect(UsageClient.map(URLError(.timedOut)) == .timedOut)
        #expect(UsageClient.map(URLError(.notConnectedToInternet)) == .offline)
        #expect(UsageClient.map(URLError(.networkConnectionLost)) == .offline)
        #expect(UsageClient.map(URLError(.cannotFindHost)) == .cannotConnect)
        #expect(UsageClient.map(URLError(.cannotConnectToHost)) == .cannotConnect)
        #expect(UsageClientError.httpStatus(503).errorDescription == "服务错误（HTTP 503）")
        #expect(UsageClientError.decoding.errorDescription == "数据格式错误")
        #expect(UsageClientError.timedOut.errorDescription == "请求超时")
        #expect(UsageClientError.missingReadKey.errorDescription == "未配置读取密钥")
    }
}
