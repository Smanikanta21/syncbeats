import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

struct RoomWorkspaceView: View {
    @Bindable var model: AppModel
    @Bindable var room: RoomSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var accountUpdates = NativeAccountUpdates()
    let palette: NativePalette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false
    @State private var showsDevices = false
    @State private var showsJoinRoom = false
    @State private var roomCode = ""
    @State private var joiningRoom = false
    @State private var joinError: String?
    @State private var showsPlayer = false
    @State private var showsPlayerQueue = false
    @State private var isFloating = false
    @State private var library = NativeLibraryStore(prefetchesAll: true)
    #if os(macOS)
    @State private var floatingPlayer = FloatingPlayerController()
    @State private var fullScreenPlayer = FullScreenPlayerController()
    #endif

    var body: some View {
        GeometryReader { geometry in
            let presentation = RoomLayout.devices(width: geometry.size.width)
            VStack(spacing: 0) {
                header(wide: geometry.size.width >= 680)
                    .padding(.horizontal, geometry.size.width < 600 ? 16 : 24)
                    .padding(.vertical, 4)
                Rectangle().fill(palette.line).frame(height: 1)
                if let message = room.errorMessage ?? model.errorMessage { errorBanner(message) }
                HStack(spacing: 0) {
                    Group {
                        switch model.accountPage {
                        case .profile: AccountProfileView(model: model, room: room, palette: palette)
                        case .settings: AccountSettingsView(model: model, room: room, palette: palette)
                        case nil:
                            NativeCollectionWorkspace(section: $model.workspaceSection, library: library, room: room,
                                                      palette: palette, home: { collectionHome })
                        }
                    }
                    .nativePageTransition(value: model.accountPage)
                    .clipped()
                    #if os(macOS)
                    if showsDevices && presentation == .docked { deviceRail.frame(width: 270) }
                    #endif
                }.overlay(alignment: .trailing) {
                    #if os(macOS)
                    if showsDevices && presentation != .docked {
                        ZStack(alignment: .trailing) {
                            palette.background.opacity(0.65).onTapGesture { showsDevices = false }.accessibilityHidden(true)
                            deviceRail.frame(width: 280).shadow(color: .black.opacity(0.14), radius: 20, x: -8)
                        }
                    }
                    #endif
                }
                if !showsPlayer && !isFloating {
                    Rectangle().fill(palette.line).frame(height: 1)
                    RoomMiniPlayer(room: room, palette: palette, onExpand: openListeningPlayer,
                                   onQueue: { showsPlayerQueue = true; showsPlayer = true }, onFloat: floatPlayer)
                }
            }.overlay {
                #if os(macOS)
                if showsPlayer {
                    RoomExpandedPlayer(room: room, palette: palette, showsQueue: $showsPlayerQueue,
                                       onClose: { showsPlayer = false }, onFloat: floatPlayer, onFullScreen: {
                        #if os(macOS)
                        fullScreenPlayer.show(room: room, light: palette.light)
                        #endif
                    }).transition(reduceMotion ? .opacity : .move(edge: .bottom))
                }
                #endif
            }.animation(reduceMotion ? .easeOut(duration: 0.12) : .spring(response: 0.4, dampingFraction: 0.9), value: showsPlayer)
            .overlay(alignment: .bottom) {
                if let message = room.statusMessage {
                    Text(message).font(.system(size: 12)).padding(.horizontal, 18).padding(.vertical, 12)
                        .background(palette.raised, in: Capsule()).padding(.bottom, showsPlayer || isFloating ? 18 : room.currentTrack == nil ? 62 : 116)
                        .accessibilityAddTraits(.updatesFrequently).allowsHitTesting(false)
                }
            }
        }.background(palette.background).foregroundStyle(palette.text)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: showsPlayer)
            .task(id: room.statusMessage) {
                guard room.statusMessage != nil else { return }
                try? await Task.sleep(for: .seconds(3))
                if !Task.isCancelled { room.statusMessage = nil }
            }
            .task(id: model.libraryCredentials) {
                accountUpdates.connect(model.libraryCredentials) { kind in
                    Task {
                        if kind == "library" || kind == "all" { await library.invalidate() }
                        if kind == "profile" || kind == "all" { await model.refreshProfile() }
                        if kind == "interests" || kind == "all" { await room.loadMusicInterests(); await room.loadDiscovery(.all, refresh: true) }
                    }
                }
                await library.load(for: model.libraryCredentials)
            }
            .task(id: model.workspaceSection) { await library.open(model.workspaceSection) }
            .task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(120))
                    guard !Task.isCancelled else { return }
                    if scenePhase == .active { await library.refresh(ifOlderThan: 120); await model.refreshProfile(ifOlderThan: 120) }
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await library.refresh(ifOlderThan: 30); await model.refreshProfile(ifOlderThan: 30) } }
            }
            .onChange(of: model.accountPage) { _, page in
                if page != nil { showsDevices = false; showsPlayer = false; Task { await model.refreshProfile() } }
            }
            .onDisappear { accountUpdates.disconnect(); closeFloatingPlayer();
                #if os(macOS)
                fullScreenPlayer.close()
                #endif
            }
        #if os(macOS)
            .onChange(of: palette.light) { _, _ in if isFloating { floatPlayer() } }
        #else
            .sheet(isPresented: $showsDevices) {
                deviceRail.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
                    .presentationBackground(palette.panel).foregroundStyle(palette.text)
            }
            .fullScreenCover(isPresented: $showsPlayer) {
                FullScreenRoomPlayer(room: room, onClose: {
                    var transaction = Transaction(animation: nil)
                    transaction.disablesAnimations = true
                    withTransaction(transaction) { showsPlayer = false }
                }, startsWithQueue: showsPlayerQueue)
                    .preferredColorScheme(palette.light ? .light : .dark)
                    .presentationBackground(.clear)
            }
        #endif
    }

    private func header(wide: Bool) -> some View {
        HStack(spacing: wide ? 16 : 8) {
            if model.accountPage != nil {
                Button { model.accountPage = nil } label: {
                    Label("Back", systemImage: "chevron.left").frame(minHeight: 44)
                }
                .font(.subheadline).buttonStyle(NativeButtonStyle(palette: palette))
                .accessibilityIdentifier("account-back-home")
            } else {
                HStack(spacing: 8) {
                    BrandMark(palette: palette).frame(width: 24, height: 24)
                        .accessibilityHidden(true)
                    if wide { Text("SyncBeats").font(.subheadline.weight(.semibold)) }
                }
                if let code = model.roomID ?? room.roomID {
                    roomMenu(code)
                }
            }

            Spacer(minLength: 0)
            if room.connection == .failed {
                Button(action: room.reconnect) {
                    Group {
                        if wide { Label("Reconnect", systemImage: "arrow.clockwise") }
                        else { Image(systemName: "arrow.clockwise") }
                    }.frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(NativeButtonStyle(palette: palette))
                .accessibilityLabel("Reconnect to room")
            }
            Button { showsDevices.toggle() } label: {
                HStack(spacing: 7) {
                    Circle().fill(room.isLocalMode ? palette.quiet : room.canControl ? palette.ready : palette.quiet).frame(width: 6, height: 6)
                    if room.isLocalMode {
                        Text("Local").font(.caption)
                    } else if !room.canControl {
                        Text(room.connection.label).font(.caption)
                    }
                    Image(systemName: room.playOnThisDevice ? "hifispeaker.and.homepod" : "speaker.slash")
                    if wide {
                        Text(room.isLocalMode ? "Room off" : room.participants.count == 1 ? "1 device" : "\(room.participants.count) devices")
                    } else { Text(room.isLocalMode ? "Off" : room.participants.count.formatted()).monospacedDigit() }
                }
                    .font(.subheadline)
                    .padding(.horizontal, 10)
                    .frame(minWidth: 44, minHeight: 36)
                    .background(showsDevices ? palette.raised : .clear, in: Capsule())
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(NativeButtonStyle(palette: palette))
            .help("Connected devices & playback mode")
            .accessibilityLabel("Connected devices")
            .accessibilityValue(room.isLocalMode ? "Local mode, room off" : "\(room.connection.label), \(room.participants.count) devices")
            .accessibilityAddTraits(showsDevices ? .isSelected : [])
            AccountMenu(model: model, room: room, palette: palette)
        }
        .alert("Join a room", isPresented: $showsJoinRoom) {
            TextField("Six-digit room code", text: $roomCode)
            Button("Cancel", role: .cancel) {}
            Button("Join") {
                joiningRoom = true
                Task {
                    defer { joiningRoom = false }
                    do { try await model.joinRoom(code: roomCode) }
                    catch { joinError = error.localizedDescription }
                }
            }
        }
        .alert("Couldn't join room", isPresented: Binding(
            get: { joinError != nil }, set: { if !$0 { joinError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(joinError ?? "")
        }
    }
    private func roomMenu(_ code: String) -> some View {
        Menu {
            Button("Copy room code", systemImage: "square.on.square") { copyRoomCode(code) }
            Button("Join a room", systemImage: "person.badge.plus") {
                roomCode = ""
                showsJoinRoom = true
            }.disabled(joiningRoom)
            if model.personalRoomID != code {
                Button("Return to my room", systemImage: "house") {
                    Task { await model.returnToPersonalRoom() }
                }.disabled(joiningRoom)
            }
            Divider()
            Button(room.playOnThisDevice ? "Mute this device (stay in room)" : "Play audio on this device",
                   systemImage: room.playOnThisDevice ? "speaker.slash" : "speaker.wave.2") {
                room.setPlayOnThisDevice(!room.playOnThisDevice)
            }
            Button(room.isLocalMode ? "Turn room back on" : "Turn room off · Play locally",
                   systemImage: room.isLocalMode ? "antenna.radiowaves.left.and.right" : "wifi.slash") {
                room.setLocalMode(!room.isLocalMode)
            }
        } label: {
            Text(copied ? "Copied \(code)" : room.isLocalMode ? "Local" : "Room \(code)")
                .font(.caption.monospacedDigit().weight(.medium))
                .lineLimit(1)
                .padding(.horizontal, 8)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .fixedSize(horizontal: true, vertical: false)
        .help(copied ? "Copied room code" : "Room options")
        .accessibilityLabel(copied ? "Room code copied" : "Room options for \(code)")
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = false }
        }
    }

    private var deviceRail: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack {
                Text("Connected devices").font(.system(size: 16, weight: .medium))
                Spacer()
                Button { showsDevices = false } label: { Image(systemName: "xmark").frame(width: 28, height: 28) }
                    .buttonStyle(NativeButtonStyle(palette: palette)).accessibilityLabel("Close devices")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 12) {
                        Toggle(isOn: Binding(get: { !room.isLocalMode }, set: { room.setLocalMode(!$0) })) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("Room sync").font(.system(size: 13, weight: .medium))
                                Text(room.isLocalMode ? "Room is off — playing locally on this device" : "Turn off to leave the room and play locally")
                                    .font(.system(size: 11)).foregroundStyle(palette.quiet)
                            }
                        }
                        .toggleStyle(.switch).tint(palette.gold)
                        .accessibilityIdentifier("toggle-room-sync")

                        Rectangle().fill(palette.line).frame(height: 1)

                        Toggle(isOn: Binding(get: { room.playOnThisDevice }, set: { room.setPlayOnThisDevice($0) })) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("Play on this device").font(.system(size: 13, weight: .medium))
                                Text(room.playOnThisDevice ? "Outputting room audio on this \(NativeDevice.thisDevice)" : "Silenced here — room keeps playing for others")
                                    .font(.system(size: 11)).foregroundStyle(palette.quiet)
                            }
                        }
                        .toggleStyle(.switch).tint(palette.gold)
                        .accessibilityIdentifier("toggle-play-on-device")
                    }
                    .padding(12)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: 12))

                    if !room.isLocalMode {
                        RoomPlaybackGraph(room: room, palette: palette)
                            .id(room.playbackEpoch)
                    }
                    ForEach(room.participants) { participant in
                        let own = participant.id == room.ownSocketID
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: own ? NativeDevice.symbol : participant.deviceSymbol).font(.system(size: 18)).foregroundStyle(palette.secondary).frame(width: 26)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(participant.displayName).font(.system(size: 13, weight: .medium)).lineLimit(2)
                                Text(own ? (!room.playOnThisDevice ? "Audio off on this device · \(NativeDevice.thisDevice)" : room.localAudioSuspended ? "Audio interrupted · tap Play to resume" : room.audio.loading ? "Preparing audio · \(NativeDevice.thisDevice)" : room.audio.error != nil ? "Audio unavailable · \(NativeDevice.thisDevice)" : "Local playback · \(NativeDevice.thisDevice)") : participant.isMuted == true ? "Not playing on this device" : participant.isReady ? "Ready to play" : participant.isBlocked == true ? "Enable audio on this device" : "Preparing audio")
                                    .font(.system(size: 11)).foregroundStyle(palette.quiet)
                                if !own {
                                    RoomDeviceConnectionStatus(participantID: participant.id, room: room, palette: palette)
                                    RoomDeviceVolume(participant: participant, room: room, palette: palette)
                                }

                                RoomAudioOutputsView(participant: participant, room: room, palette: palette).padding(.top, 4)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }.padding(12).background(palette.raised, in: RoundedRectangle(cornerRadius: 12))
                    }
                    if !room.isLocalMode && room.participants.isEmpty { Text("Join this room from another device to listen together.").font(.system(size: 13)).foregroundStyle(palette.secondary) }
                }
            }
        }.padding(16).background(palette.panel).overlay(alignment: .leading) { Rectangle().fill(palette.line).frame(width: 1) }
    }
    @ViewBuilder private var collectionHome: some View {
        if model.isLoadingRoom || model.roomID == nil {
            openingRoom
        } else {
            RoomHomeView(room: room, palette: palette, onRefresh: {
                await library.invalidate()
                await room.loadListeningHistory()
                await room.loadMusicInterests()
            }, isRefreshing: library.managementBusy || room.isLoadingHistory || room.isLoadingMusicInterests, onSaveSong: { result in
                Task {
                    await library.save(result)
                    if let error = library.error { room.errorMessage = error }
                    else { room.statusMessage = library.message }
                }
            }, savedSongIDs: library.savedYoutubeIDs, librarySongs: library.songs, accountID: model.account?.id ?? "")
        }
    }

    private var openingRoom: some View {
        VStack(spacing: 20) {
            if model.isLoadingRoom { NativeLoader(title: "Opening your room", detail: "Getting your shared queue ready", palette: palette) }
            else { GoldButton(title: "Retry opening room", palette: palette) { Task { await model.loadRoom() } } }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle")
            Text(message).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if room.connection == .failed { Button("Reconnect", action: room.reconnect).buttonStyle(NativeButtonStyle(palette: palette)) }
            Button("Dismiss") { room.errorMessage = nil; model.errorMessage = nil }.buttonStyle(NativeButtonStyle(palette: palette))
        }.foregroundStyle(palette.error).padding(.horizontal, 24).padding(.vertical, 12)
    }
    private func copyRoomCode(_ code: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(code, forType: .string)
        #else
        UIPasteboard.general.string = code
        #endif
        copied = true
    }
    private func openListeningPlayer() {
        #if os(macOS)
        fullScreenPlayer.show(room: room, light: palette.light)
        #else
        showsPlayerQueue = false
        showsPlayer = true
        #endif
    }
    private func floatPlayer() {
        #if os(macOS)
        showsPlayer = false; isFloating = true
        floatingPlayer.show(room: room, palette: palette, onExpand: { queue in
            closeFloatingPlayer()
            if queue { showsPlayerQueue = true; showsPlayer = true }
            else { openListeningPlayer() }
        }, onClose: { isFloating = false })
        #endif
    }
    private func closeFloatingPlayer() {
        #if os(macOS)
        floatingPlayer.close()
        #endif
        isFloating = false
    }
}

struct RoomDeviceVolume: View {
    let participant: RoomParticipant
    let room: RoomSession
    let palette: NativePalette
    @State private var draft: Double?
    private var value: Double { min(max(draft ?? participant.volume ?? 100, 0), 100) }
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: value == 0 ? "speaker.slash" : "speaker.wave.1").font(.system(size: 10)).foregroundStyle(palette.quiet)
            Slider(value: Binding(get: { value }, set: { draft = $0 }), in: 0...100) { editing in
                if !editing, let draft { room.setParticipantVolume(draft, socketID: participant.id); self.draft = nil }
            }.tint(palette.gold).disabled(!room.canControl).accessibilityLabel("Volume for \(participant.displayName)")
                .accessibilityValue("\(Int(value)) percent")
        }.padding(.top, 4)
    }
}
