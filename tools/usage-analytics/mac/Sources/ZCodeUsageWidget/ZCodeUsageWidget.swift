import AppIntents
import SwiftUI
import UsageCore
import WidgetKit

@main
struct ZCodeUsageWidgetBundle: WidgetBundle {
    var body: some Widget {
        ZCodeUsageWidget()
    }
}

struct ZCodeUsageWidget: Widget {
    static let kind = "ZCodeUsageWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: UsageTimelineProvider()) { entry in
            UsageWidgetView(state: entry.state)
        }
        .configurationDisplayName(UsageConfig.displayName)
        .description("显示累计安装数、10 天活跃和 1 天活跃。")
        .supportedFamilies([.systemMedium])
    }
}

struct UsageEntry: TimelineEntry {
    let date: Date
    let state: WidgetUsageState
}

struct UsageTimelineProvider: TimelineProvider {
    private let service = UsageWidgetService()

    func placeholder(in context: Context) -> UsageEntry {
        UsageEntry(date: Date(), state: .placeholder)
    }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (UsageEntry) -> Void) {
        let state: WidgetUsageState = context.isPreview ? .placeholder : service.cachedState()
        completion(UsageEntry(date: Date(), state: state))
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<UsageEntry>) -> Void) {
        Task {
            let now = Date()
            let state = await service.refreshIfNeeded()
            let next = UsageConfig.nextRefreshDate(after: now)
            completion(Timeline(entries: [UsageEntry(date: now, state: state)], policy: .after(next)))
        }
    }
}

private struct UsageWidgetView: View {
    let state: WidgetUsageState

    private var summary: UsageSummary? {
        if let summary = state.summary {
            return summary
        }
        if case .placeholder = state {
            return UsageSummary(total: 1280, active1d: 64, active10d: 320, generatedAt: "")
        }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text(UsageConfig.displayName)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button(intent: RefreshUsageIntent()) {
                    Label("刷新", systemImage: "arrow.clockwise")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.quaternary, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("刷新用量")
            }

            HStack(alignment: .top, spacing: 10) {
                MetricColumn(title: "累计安装数", value: summary?.total)
                MetricColumn(title: "10 天活跃", value: summary?.active10d)
                MetricColumn(title: "1 天活跃", value: summary?.active1d)
            }

            Spacer(minLength: 0)

            statusView
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .containerBackground(for: .widget) {
            LinearGradient(
                colors: [Color.accentColor.opacity(0.18), Color(nsColor: .windowBackgroundColor)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    @ViewBuilder
    private var statusView: some View {
        switch state {
        case .unconfigured:
            statusLine(icon: "slash.circle", iconColor: .secondary, text: "未配置", textColor: .secondary)
        case .placeholder:
            statusLine(icon: "sparkles", iconColor: .secondary, text: "示例数据", textColor: .secondary)
        case .empty:
            statusLine(icon: "clock", iconColor: .secondary, text: "暂无数据", textColor: .secondary)
        case .failed(let message):
            statusLine(icon: "exclamationmark.triangle.fill", iconColor: .red, text: message, textColor: .red)
        case .ready(let snapshot, let staleReason):
            if let staleReason {
                statusLine(
                    icon: "exclamationmark.triangle.fill",
                    iconColor: .orange,
                    text: "\(staleReason) · 数据 \(snapshot.summary.generatedAtText)",
                    textColor: .orange
                )
            } else {
                statusLine(
                    icon: "checkmark.circle.fill",
                    iconColor: .green,
                    text: "已更新 · \(snapshot.summary.generatedAtText)",
                    textColor: .secondary
                )
            }
        }
    }

    private func statusLine(icon: String, iconColor: Color, text: String, textColor: Color) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .foregroundStyle(iconColor)
            Text(text)
                .foregroundStyle(textColor)
        }
        .font(.caption)
    }
}

private struct MetricColumn: View {
    let title: String
    let value: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption)
                .foregroundStyle(Color.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(value.map(String.init) ?? "—")
                .font(.system(size: 24, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.55)
                .foregroundStyle(value == nil ? Color.secondary : Color.primary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
