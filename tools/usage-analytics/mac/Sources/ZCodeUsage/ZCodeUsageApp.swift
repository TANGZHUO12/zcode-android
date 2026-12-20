import SwiftUI
import UsageCore

@main
struct ZCodeUsageApp: App {
    var body: some Scene {
        Window(UsageConfig.displayName, id: "install-help") {
            InstallHelpView()
        }
        .windowResizability(.contentSize)
        .defaultPosition(.center)
    }
}

private struct InstallHelpView: View {
    private let steps: [(number: String, text: String)] = [
        ("1", "首次打开本 App 即完成安装，并把本机安全配置中的读取密钥同步给小组件。"),
        ("2", "在桌面右键选择“编辑小组件…”，搜索“\(UsageConfig.displayName)”并添加。"),
        ("3", "小组件每 30 分钟自动刷新（系统可能略有延后），也可点小组件上的“刷新”按钮立即更新。"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("添加「\(UsageConfig.displayName)」桌面小组件")
                .font(.title3.weight(.semibold))

            VStack(alignment: .leading, spacing: 12) {
                ForEach(steps, id: \.number) { step in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(step.number)
                            .font(.caption.weight(.bold).monospacedDigit())
                            .foregroundStyle(.white)
                            .frame(width: 20, height: 20)
                            .background(Color.accentColor, in: Circle())
                        Text(step.text)
                            .font(.body)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            Divider()

            Text("若小组件显示“未配置”，请部署者先在源码中填写服务地址并重新构建。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(22)
        .frame(width: 390, height: 300, alignment: .topLeading)
        .onAppear {
            HostKeyProvisioner.syncReadKeyToWidget()
        }
    }
}
