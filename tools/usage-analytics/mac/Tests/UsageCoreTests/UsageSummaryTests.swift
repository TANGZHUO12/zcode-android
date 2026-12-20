import Foundation
import Testing
@testable import UsageCore

@Suite struct UsageSummaryTests {
    @Test func decodesExpectedSummaryPayload() throws {
        let json = #"{"total":1234,"active1d":56,"active10d":789,"generatedAt":"2026-12-20T08:30:00Z"}"#
        let summary = try UsageSummary.decode(from: Data(json.utf8))
        #expect(
            summary == UsageSummary(
                total: 1234,
                active1d: 56,
                active10d: 789,
                generatedAt: "2026-12-20T08:30:00Z"
            )
        )
    }

    @Test func decodesZeroCountsAndIgnoresExtraFields() throws {
        let json = #"{"total":0,"active1d":0,"active10d":0,"generatedAt":"2026-12-20T08:30:00.123Z","extra":"ignored"}"#
        let summary = try UsageSummary.decode(from: Data(json.utf8))
        #expect(summary.total == 0)
        #expect(summary.active1d == 0)
        #expect(summary.active10d == 0)
    }

    @Test func rejectsMissingRequiredField() {
        let json = #"{"total":1234,"active1d":56,"generatedAt":"2026-12-20T08:30:00Z"}"#
        #expect(throws: DecodingError.self) {
            _ = try UsageSummary.decode(from: Data(json.utf8))
        }
    }

    @Test func rejectsMalformedJSON() {
        #expect(throws: DecodingError.self) {
            _ = try UsageSummary.decode(from: Data("not json".utf8))
        }
    }

    @Test func formatsISO8601GeneratedAtIncludingFractionalSeconds() {
        let plain = "2026-12-20T08:30:00Z"
        #expect(UsageSummary.formatGeneratedAt(plain) != plain)
        let fractional = "2026-12-20T08:30:00.123Z"
        #expect(UsageSummary.formatGeneratedAt(fractional) != fractional)
        let summary = UsageSummary(total: 1, active1d: 1, active10d: 1, generatedAt: plain)
        #expect(summary.generatedAtText == UsageSummary.formatGeneratedAt(plain))
    }

    @Test func keepsUnparseableGeneratedAtAndHandlesBlank() {
        #expect(UsageSummary.formatGeneratedAt("not-a-timestamp") == "not-a-timestamp")
        #expect(UsageSummary.formatGeneratedAt("  ") == "—")
    }
}
