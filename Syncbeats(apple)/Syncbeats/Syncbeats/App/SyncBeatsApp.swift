import SwiftUI
#if os(iOS)
import UIKit
#endif

@main
struct SyncBeatsApp: App {
    @State private var model = AppModel()
    @State private var room = RoomSession()
    #if os(iOS)
    @State private var mobilePlayback = MobilePlaybackController()
    #endif
    var body: some Scene {
        #if os(macOS)
        Window("SyncBeats", id: "main") {
            NativeEntryView(model: model, room: room).frame(minWidth: 520, minHeight: 420)
                .background { NotchLifecycle(model: model, room: room) }
        }
        .defaultSize(width: 960, height: 720)
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing: .newItem) { }
            CommandMenu("Room") {
                Toggle("Notch player", isOn: $model.notchEnabled)
                    .keyboardShortcut("n", modifiers: [.command, .option])
                    .disabled(model.phase != .signedIn)
            }
        }
        #else
        WindowGroup {
            NativeEntryView(model: model, room: room)
                .task { mobilePlayback.start(room: room) }
        }
        #endif
    }
}

struct NativeEntryView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: AppModel
    var room = RoomSession()
    var runsLifecycle = true
    private var palette: NativePalette { NativePalette(light: model.appearance == "light") }
    var body: some View {
        VStack(spacing: 0) {
            if model.phase != .signedIn && model.phase != .launch && model.phase != .restoring {
                chrome
                Rectangle().fill(palette.line).frame(height: 1)
            }
            ZStack {
                switch model.phase {
                case .launch: LaunchView(palette: palette)
                case .introduction: IntroductionView(model: model, palette: palette)
                case .authentication: AuthenticationView(model: model, palette: palette)
                case .verification: VerificationView(model: model, palette: palette)
                case .restoring, .restoreFailed: SessionRecoveryView(model: model, palette: palette)
                case .signedIn:
                    RoomWorkspaceView(model: model, room: room, palette: palette)
                        .id(model.account?.id)
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
                .nativePageTransition(value: model.phase)
                .clipped()
        }
        .background(palette.background)
        .foregroundStyle(palette.text)
        .tint(palette.gold)
        .preferredColorScheme(palette.light ? .light : .dark)
        .task {
            if runsLifecycle {
                if model.phase == .launch { model.finishLaunch() }
                await model.start()
            }
        }
        .task(id: "\(model.phase)-\(model.roomID ?? "")") {
            guard runsLifecycle else { return }
            if model.phase == .signedIn, let credentials = model.roomCredentials { room.connect(credentials) }
            else { room.disconnect() }
        }
        #if os(iOS)
        .statusBarHidden(model.phase == .launch || model.phase == .restoring)
        .onAppear { NativeDisplaySleep.allowForApplication() }
        .onChange(of: model.phase) { NativeDisplaySleep.allowForApplication() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            NativeDisplaySleep.allowForApplication()
        }
        .onChange(of: scenePhase) { _, phase in
            NativeDisplaySleep.allowForApplication()
            if phase == .active, model.phase == .signedIn { room.returnToForeground() }
            if phase == .background { room.enterBackground() }
        }
        #endif
    }
    private var chrome: some View {
        HStack(spacing: 8) {
            BrandMark(palette: palette).frame(width: 24, height: 24)
            Text("SyncBeats").font(.system(size: 12, weight: .medium))
            Spacer()
            HStack(spacing: 2) {
                ForEach(["dark", "light"], id: \.self) { choice in
                    Button { model.appearance = choice } label: {
                        Image(systemName: choice == "dark" ? "moon" : "sun.max")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(model.appearance == choice ? palette.gold : palette.secondary)
                            .frame(width: 44, height: 44)
                            .background(model.appearance == choice ? palette.raised : .clear, in: RoundedRectangle(cornerRadius: 8))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .accessibilityLabel(choice.capitalized + " appearance")
                        .accessibilityAddTraits(model.appearance == choice ? .isSelected : [])
                }
            }
        }
        .padding(.vertical, 4)
        #if os(macOS)
        .padding(.horizontal, 28)
        #else
        .padding(.horizontal, 20)
        #endif
        .background(palette.panel.opacity(0.5))
    }
}
