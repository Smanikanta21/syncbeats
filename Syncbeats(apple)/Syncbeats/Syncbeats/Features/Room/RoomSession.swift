import Foundation
import Network
import Observation
import SocketIO
#if os(iOS)
import UIKit
#endif

/// One server-authoritative room shared by the main window and notch.
/// Local audio and every player view follow the server-authoritative timeline.
@MainActor @Observable
final class RoomSession {
    private(set) var connection: RoomConnectionState = .idle
    private(set) var roomID: String?
    private(set) var queue: [RoomTrack] = []
    private var roomInstanceID: String?
    private var queueVersion: Int?
    private(set) var participants: [RoomParticipant] = []
    private(set) var currentTrackURL: String?
    private(set) var isPlaying = false
    private(set) var pendingPlay = false
    private(set) var localAudioSuspended = false
    private(set) var playOnThisDevice = true
    private(set) var isLocalMode = false
    private(set) var shuffle = false
    private(set) var repeatMode = "off"
    private(set) var autoplayEnabled = true
    private(set) var supportsAutoplay = false
    private(set) var searchResults: [RoomSearchResult] = []
    private(set) var isSearching = false
    private(set) var addingURLs: Set<String> = []
    var errorMessage: String?
    var searchQuery = ""
    private(set) var recommendations: [RoomSearchResult] = []
    private(set) var musicFeed: MusicFeed?
    private(set) var musicCatalog: MusicCatalog?
    private(set) var isLoadingMusicInterests = false
    private(set) var isSavingMusicInterests = false
    var musicInterestsError: String?
    @ObservationIgnored private var musicInterestsGeneration = UUID()

    @ObservationIgnored private var lastLoggedTrackID: String?
    private(set) var recentSearches: [String] = []
    private(set) var listeningHistory: [RoomSearchResult] = []
    private(set) var recentRoomTracks: [RoomTrack] = []
    private(set) var isLoadingDiscovery = false
    private(set) var isLoadingHistory = false
    private(set) var isReordering = false
    var discoveryError: String?
    var historyError: String?
    var statusMessage: String?

    @ObservationIgnored private var manager: SocketManager?
    @ObservationIgnored private var socket: SocketIOClient?
    @ObservationIgnored private var audioPlaybackInstanceID: String?
    @ObservationIgnored private var audioPlaybackEpoch: Double?
    @ObservationIgnored private var finishedTrack: RoomTrack?
    private(set) var serverHasCurrentTrack = false
    private(set) var preparingLibraryPlayback = false
    @ObservationIgnored private var librarySequenceGeneration = UUID()
    @ObservationIgnored private var preparingSequence = false
    @ObservationIgnored private var waitingForSequenceTrackID: String?
    @ObservationIgnored private var credentials: RoomCredentials?
    @ObservationIgnored private var deviceIdentityAnnounced = false
    @ObservationIgnored private var receivedAt = Date()
    private(set) var playbackEpoch: Double?
    private var playbackOffset: Double = 0
    private var playbackInstanceID: String?
    private var serverOffset: Double = 0
    private var measuredDurations: [String: Double] = [:]
    let audio = NativeRoomAudio()
    let hybrid = NativeHybridRelay()
    @ObservationIgnored private var cloudOffset = 0.0
    @ObservationIgnored private var cloudUncertainty = 0.0
    @ObservationIgnored private var lastCloudClock: NativeClockStamp?
    @ObservationIgnored private var lastLocalClock: NativeClockStamp?
    @ObservationIgnored private var lastQualityReport: TimeInterval = -.infinity
    @ObservationIgnored private var reportedPlaybackEpoch: Double?
    private var cloudNetwork = NativeNetworkSamples()
    private var participantTelemetry: [String: (value: ParticipantTelemetryReport, uptime: TimeInterval)] = [:]
    @ObservationIgnored private var clockTask: Task<Void, Never>?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private var previousPath: (reachable: Bool, hasLAN: Bool)?
    @ObservationIgnored private var driftTask: Task<Void, Never>?
    @ObservationIgnored private var localLoopTask: Task<Void, Never>?
    @ObservationIgnored private var localAutoplayTask: Task<Void, Never>?
    @ObservationIgnored private var localCanonicalQueue: [RoomTrack]?
    @ObservationIgnored private var syncProbes: [Int: NativeClockStamp] = [:]
    @ObservationIgnored private var syncSamples: [(offset: Double, rtt: Double)] = []
    @ObservationIgnored private var syncSequence = 0
    @ObservationIgnored private var lastPongSequence = 0
    @ObservationIgnored private var syncParameters = NativeSyncParameters.forRTT(0)
    @ObservationIgnored private var positionAtReceipt: Double = 0
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored private var searchGeneration = UUID()
    @ObservationIgnored private var discoveryGeneration = UUID()
    @ObservationIgnored private var discoveryCache: [DiscoveryGenre: [RoomSearchResult]] = [:]
    @ObservationIgnored private let http: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 30
        return URLSession(configuration: configuration)
    }()

    var currentTrack: RoomTrack? { queue.first(where: { $0.isCurrent == true }) ?? queue.first(where: { currentTrackURL.map(YouTubeIdentity.key(for:)) == YouTubeIdentity.key(for: $0.trackUrl) }) }
    var upcoming: [RoomTrack] {
        guard let current = currentTrack, let index = queue.firstIndex(where: { $0.id == current.id }) else { return queue }
        return Array(queue.dropFirst(index + 1))
    }
    var duration: Double? {
        if let url = currentTrackURL, let measured = measuredDurations[YouTubeIdentity.key(for: url)] { return measured }
        return currentTrack?.durationSec.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
    }
    func duration(for track: RoomTrack) -> Double? {
        measuredDurations[YouTubeIdentity.key(for: track.trackUrl)] ?? track.playableDuration
    }
    var canControl: Bool { isLocalMode || connection == .connected }
    var ownSocketID: String? { socket?.sid }

    /// Display and audio share the same server epoch and measured clock offset.
    func position(at date: Date = Date()) -> Double {
        let value: Double
        if isPlaying && !pendingPlay, let playbackEpoch {
            value = max(playbackOffset, (date.timeIntervalSince1970 * 1000 + serverOffset - playbackEpoch) / 1000)
        } else {
            let elapsed = isPlaying && !pendingPlay ? max(0, date.timeIntervalSince(receivedAt)) : 0
            value = max(0, positionAtReceipt + elapsed)
        }
        if let duration { return min(value, duration) }
        return value
    }

    func connect(_ credentials: RoomCredentials) {
        if !isLocalMode, self.credentials == credentials, connection != .failed, connection != .idle { return }
        let savedPlayOnDevice = playOnThisDevice
        disconnect()
        playOnThisDevice = savedPlayOnDevice
        self.credentials = credentials
        audio.configureHybrid(hybrid)
        watchNetworkPath()
        audio.onOutputsChanged = { [weak self] reschedule in
            guard let self else { return }
            if self.deviceIdentityAnnounced { self.announceAudioOutputs() }
            if reschedule { self.followAudio(force: true) }
        }
        audio.startMonitoringOutputs()
        hybrid.renewCredential = { [weak self] in self?.emit("hybrid:join") }
        hybrid.clockEstimate = { [weak self] in
            #if os(macOS)
            let now = NativeClockStamp.now()
            guard let self, self.hybrid.isClockLeader, self.canControl,
                  self.lastCloudClock?.isFresh(at: now, maxAge: 30) == true else { return nil }
            return (now.wallMS + self.cloudOffset, self.cloudUncertainty)
            #else
            return nil
            #endif
        }
        hybrid.onClockSample = { [weak self] offset, rtt, uncertainty in
            let now = NativeClockStamp.now()
            guard let self, offset.isFinite, rtt < 100, uncertainty < max(200, self.cloudUncertainty * 2),
                  self.lastCloudClock?.isFresh(at: now, maxAge: 30) == true else { return }
            self.lastLocalClock = now
            self.serverOffset = offset
        }
        hybrid.playbackEstimate = { [weak self] in self?.playbackAlignment(at: .now()) }
        roomID = credentials.roomID
        connection = .connecting
        NativeDiagnostics.info("Socket", "Connecting")
        let manager = SocketManager(socketURL: credentials.baseURL, config: [
            .log(false), .forceWebsockets(true), .reconnects(true), .reconnectAttempts(-1),
            .reconnectWait(2), .handleQueue(.main),
            .extraHeaders(["Authorization": "Bearer \(credentials.token)", "x-device-id": credentials.deviceID])
        ])
        self.manager = manager
        let socket = manager.defaultSocket
        self.socket = socket
        socket.on(clientEvent: .connect) { [weak self] _, _ in
            guard let self else { return }
            self.connection = .connecting
            self.deviceIdentityAnnounced = false
            self.errorMessage = nil
            self.audio.clearNetworkFailure()
            NativeDiagnostics.info("Socket", "Connected; joining room")
            self.socket?.emit("room:join", ["roomId": credentials.roomID,
                "displayName": credentials.displayName + " · " + NativeDevice.name, "userId": credentials.userID,
                "deviceId": credentials.deviceID, "isReady": false] as [String: Any])
            self.startClockSync()
        }
        socket.on(clientEvent: .disconnect) { [weak self] _, _ in
            guard let self, self.credentials != nil, self.connection != .failed else { return }
            self.connection = .reconnecting
            self.participants.removeAll()
            NativeDiagnostics.info("Socket", "Disconnected; reconnecting")
            self.audio.pause()
            self.hybrid.stop()
            self.resetTelemetry()
            self.clockTask?.cancel(); self.driftTask?.cancel()
        }
        socket.on(clientEvent: .reconnectAttempt) { [weak self] _, _ in
            guard self?.connection != .failed else { return }
            self?.connection = .reconnecting
        }
        socket.on(clientEvent: .error) { [weak self] _, _ in
            guard let self, self.connection != .failed else { return }
            self.connection = .reconnecting
            self.errorMessage = "Couldn't connect to the room. Check that your server is running."
            NativeDiagnostics.info("Socket", "Connection error; retrying")
        }
        socket.on("sync:pong") { [weak self] data, _ in
            guard let self, let pong = data.first as? [String: Any] else { return }
            self.receiveClock(pong)
        }
        socket.on("room:participantStats") { [weak self] data, _ in
            guard let message = data.first as? [String: Any] else { return }
            self?.receiveTelemetry(message)
        }
        socket.on("room:audioOutputVolume") { [weak self] data, _ in
            guard let self, let change = data.first as? [String: Any],
                  change["roomId"] as? String == self.roomID,
                  let outputID = change["outputId"] as? String, let volume = change["volume"] as? Double else { return }
            self.audio.setOutputVolume(volume, outputID: outputID)
        }
        socket.on("hybrid:session") { [weak self] data, _ in
            guard let self, let object = data.first,
                  let bytes = try? JSONSerialization.data(withJSONObject: object),
                  let credential = try? JSONDecoder().decode(NativeHybridCredential.self, from: bytes),
                  credential.roomId == self.roomID else { return }
            self.hybrid.accept(credential)
        }
        for event in ["room:snapshot", "room:stateChanged"] {
            socket.on(event) { [weak self] data, _ in
                guard let self, let object = data.first else { return }
                do {
                    let snapshot = try JSONDecoder().decode(RoomSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
                    guard snapshot.roomId == self.roomID else { return }
                    self.apply(snapshot, fullSnapshot: event == "room:snapshot")
                    if !self.deviceIdentityAnnounced,
                       snapshot.participants.contains(where: { $0.socketId == self.ownSocketID }) {
                        self.deviceIdentityAnnounced = true
                        self.announceAudioOutputs()
                        self.emit("hybrid:join")
                    }
                    // Exclude this Mac only while its current file is unavailable.
                    // Ready snapshots must not put a loaded player back into blocked state.
                    if !self.playOnThisDevice {
                        if let own = snapshot.participants.first(where: { $0.socketId == self.socket?.sid }),
                           own.isBlocked != true || own.isMuted != true {
                            self.socket?.emit("playback:blocked", ["roomId": snapshot.roomId, "blocked": true, "muted": true] as [String: Any])
                        }
                    } else if self.currentTrackURL != nil,
                       self.audio.loadedKey != self.currentTrackURL.map(YouTubeIdentity.key(for:)),
                       let own = snapshot.participants.first(where: { $0.socketId == self.socket?.sid }), own.isBlocked != true {
                        self.socket?.emit("playback:blocked", ["roomId": snapshot.roomId, "blocked": true] as [String: Any])
                    }
                } catch {
                    NativeDiagnostics.failure("Socket", "Decode room update", error: error)
                    self.errorMessage = "Couldn't read the room update. Reconnect to try again."
                }
            }
        }
        // Queue mutations can arrive independently of playback snapshots.
        socket.on("playback:pause") { [weak self] data, _ in
            guard let payload = data.first as? [String: Any], payload["senderId"] as? String != "system" else { return }
            self?.waitingForSequenceTrackID = nil
        }
        socket.on("room:queueChanged") { [weak self] data, _ in
            guard let self, self.canControl, let payload = data.first else { return }
            do {
                let update = try JSONDecoder().decode(RoomQueueUpdate.self, from: JSONSerialization.data(withJSONObject: payload))
                self.apply(update)
            } catch {
                NativeDiagnostics.failure("Socket", "Decode room queue", error: error)
                self.resync()
            }
        }
        socket.on("room:trackSet") { [weak self] _, _ in self?.resync() }
        socket.on("room:joinPendingApproval") { [weak self] _, _ in
            self?.errorMessage = "Waiting for the host to approve your request."
        }
        socket.on("room:participantJoined") { [weak self] _, _ in self?.resync() }
        socket.on("room:participantLeft") { [weak self] data, _ in
            guard let self else { return }
            if let id = data.first as? String {
                self.participants.removeAll { $0.id == id }
                self.participantTelemetry.removeValue(forKey: id)
            }
            self.resync()
        }
        socket.on("room:joinPendingApproval") { [weak self] _, _ in self?.connection = .awaitingApproval }
        for event in ["room:notFound", "room:joinDenied", "room:kicked"] {
            socket.on(event) { [weak self] data, _ in
                guard let self else { return }
                let payload = data.first as? [String: Any]
                self.errorMessage = payload?["message"] as? String ?? payload?["reason"] as? String ?? "You couldn't join this room. Try reconnecting."
                self.connection = .failed
                self.socket?.disconnect()
            }
        }
        socket.on("error") { [weak self] data, _ in
            self?.errorMessage = (data.first as? [String: Any])?["message"] as? String ?? "That action couldn't be completed."
        }
        socket.connect()
    }

    func disconnect() {
        pathMonitor?.cancel()
        pathMonitor = nil
        previousPath = nil
        hybrid.stop()
        resetTelemetry()
        audioPlaybackInstanceID = nil; audioPlaybackEpoch = nil; finishedTrack = nil; serverHasCurrentTrack = false
        preparingLibraryPlayback = false
        clockTask?.cancel(); clockTask = nil
        driftTask?.cancel(); driftTask = nil
        localLoopTask?.cancel(); localLoopTask = nil
        localAutoplayTask?.cancel(); localAutoplayTask = nil
        localCanonicalQueue = nil
        isLocalMode = false
        playOnThisDevice = true
        syncProbes = [:]; syncSamples = []; serverOffset = 0; playbackEpoch = nil
        audio.reset()
        audio.stopMonitoringOutputs()
        localAudioSuspended = false
        audio.releaseOutput()
        audio.clearPrefetch()
        generation = UUID()
        discoveryGeneration = UUID()
        discoveryCache = [:]
        musicInterestsGeneration = UUID()
        musicFeed = nil; musicCatalog = nil; musicInterestsError = nil
        isLoadingMusicInterests = false; isSavingMusicInterests = false
        recommendations = []
        lastLoggedTrackID = nil
        recentSearches = []
        listeningHistory = []
        recentRoomTracks = []
        discoveryError = nil
        historyError = nil
        statusMessage = nil
        isLoadingDiscovery = false
        isLoadingHistory = false
        isReordering = false
        searchGeneration = UUID()
        if let roomID, socket?.status == .connected { socket?.emit("room:leave", ["roomId": roomID]) }
        socket?.removeAllHandlers()
        manager?.disconnect()
        socket = nil
        manager = nil
        credentials = nil
        roomID = nil
        connection = .idle
        queue = []
        roomInstanceID = nil
        queueVersion = nil
        participants = []
        currentTrackURL = nil
        isPlaying = false
        pendingPlay = false
        positionAtReceipt = 0
        shuffle = false
        repeatMode = "off"
        autoplayEnabled = true
        supportsAutoplay = false
        preparingSequence = false
        waitingForSequenceTrackID = nil
        searchResults = []
        searchQuery = ""
        isSearching = false
        addingURLs = []
        errorMessage = nil
    }

    func reconnect() {
        guard let credentials else { return }
        disconnect()
        connect(credentials)
    }

    private func watchNetworkPath() {
        let monitor = NWPathMonitor()
        let active = generation
        monitor.pathUpdateHandler = { [weak self] path in
            let reachable = path.status == .satisfied
            let hasLAN = reachable && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
            Task { @MainActor [weak self] in
                guard let self, self.generation == active else { return }
                let previous = self.previousPath
                guard previous?.reachable != reachable || previous?.hasLAN != hasLAN else { return }
                self.previousPath = (reachable, hasLAN)
                self.hybrid.setLocalPathAvailable(hasLAN)
                if !hasLAN {
                    self.lastLocalClock = nil
                    self.serverOffset = self.cloudOffset
                }
                if previous != nil, reachable, self.canControl {
                    self.audio.clearNetworkFailure()
                    self.resync()
                    self.startClockSync()
                }
                self.recordPlaybackState()
            }
        }
        pathMonitor = monitor
        monitor.start(queue: DispatchQueue(label: "in.syncbeats.room.network", qos: .utility))
    }

    @discardableResult
    private func applyQueue(_ tracks: [RoomTrack], version: Int?) -> Bool {
        if let queueVersion, version.map({ $0 < queueVersion }) ?? true { return false }
        queue = tracks
        queueVersion = version
        return true
    }

    func apply(_ update: RoomQueueUpdate) {
        guard !isLocalMode, canControl, update.roomId == roomID else { return }
        guard update.roomInstanceId == roomInstanceID else { resync(); return }
        guard applyQueue(update.queue, version: update.queueVersion) else { return }
        if let shuffle = update.shuffle { self.shuffle = shuffle }
        if let repeatMode = update.repeatMode { self.repeatMode = repeatMode }
        if let autoplay = update.autoplay { self.autoplayEnabled = autoplay; self.supportsAutoplay = true }
        hybrid.updateMembers(participants, ownID: ownSocketID ?? "", tracks: queue)
        if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
    }

    func apply(_ snapshot: RoomSnapshot, fullSnapshot: Bool = true) {
        if fullSnapshot || roomInstanceID == nil {
            if roomInstanceID != snapshot.roomInstanceId { queueVersion = nil }
            roomInstanceID = snapshot.roomInstanceId
        }
        guard snapshot.roomInstanceId == roomInstanceID else { return }
        let previous = currentTrack
        guard applyQueue(snapshot.queue, version: snapshot.queueVersion) else { return }
        if connection == .connecting || connection == .reconnecting { errorMessage = nil }
        if let previous, previous.trackUrl != snapshot.trackUrl, isPlaying {
            recentRoomTracks = [previous] + recentRoomTracks.filter { $0.id != previous.id }
            recentRoomTracks = Array(recentRoomTracks.prefix(6))
        }
        roomID = snapshot.roomId
        participants = snapshot.participants
        let memberIDs = Set(participants.map(\.id))
        participantTelemetry = participantTelemetry.filter { memberIDs.contains($0.key) }
        hybrid.updateMembers(snapshot.participants, ownID: ownSocketID ?? "", tracks: queue)
        serverHasCurrentTrack = snapshot.trackUrl != nil
        let finishedSelection = snapshot.trackUrl == nil ? finishedTrack.flatMap { finished in queue.first { $0.id == finished.id } } : nil
        currentTrackURL = snapshot.trackUrl ?? finishedSelection?.trackUrl
        isPlaying = snapshot.isPlaying ?? (snapshot.state.lowercased() == "playing")
        pendingPlay = snapshot.pendingPlay ?? false
        playbackEpoch = snapshot.timeline?.startEpoch ?? snapshot.startEpoch ?? snapshot.scheduledStartEpoch
        playbackOffset = snapshot.timeline?.pauseOffset ?? snapshot.pauseOffset ?? 0
        playbackInstanceID = snapshot.playbackInstanceId
        positionAtReceipt = snapshot.position.isFinite ? max(0, snapshot.position / 1000) : 0
        if let finishedSelection {
            positionAtReceipt = duration(for: finishedSelection) ?? positionAtReceipt
            playbackOffset = positionAtReceipt
        }
        receivedAt = Date()
        shuffle = snapshot.shuffle
        repeatMode = snapshot.repeatMode
        autoplayEnabled = snapshot.autoplay ?? true
        supportsAutoplay = snapshot.autoplay != nil
        connection = .connected
        synchronizeAudio()
        if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
        recordPlaybackState()
    }

    private func emit(_ event: String, _ fields: [String: Any] = [:]) {
        guard canControl, let roomID, socket?.status == .connected else { return }
        socket?.emit(event, fields.merging(["roomId": roomID]) { _, new in new })
    }
    private func resync() {
        guard let roomID, socket?.status == .connected else { return }
        socket?.emit("room:resync", ["roomId": roomID])
    }

    var secondsUntilStart: Double {
        guard isPlaying, let playbackEpoch else { return 0 }
        return max(0, (playbackEpoch + playbackOffset * 1000 - Date().timeIntervalSince1970 * 1000 - serverOffset) / 1000)
    }

    func retryAudio() { audio.reset(); synchronizeAudio() }
    func recoverAudioOutput() { audio.rebuildOutput(); synchronizeAudio() }
    func returnToForeground() {
        if isLocalMode {
            startLocalLoop()
            synchronizeAudio()
            return
        }
        hybrid.setForeground(true)
        guard credentials != nil else { return }
        if canControl {
            startClockSync()
            synchronizeAudio()
        } else if socket?.status == .disconnected || socket?.status == .notConnected {
            socket?.connect()
        }
    }
    func enterBackground() { hybrid.setForeground(false) }

    func recordPlaybackState() {
        #if DEBUG
        let energy = audio.meter.read()
        let state: [String: Any] = [
            "connected": canControl, "queueCount": queue.count,
            "hasCurrentTrack": currentTrack != nil, "hasCurrentURL": currentTrackURL != nil,
            "duration": duration ?? -1, "playing": isPlaying, "pending": pendingPlay,
            "audioLoading": audio.loading, "audioLoaded": audio.loadedKey != nil,
            "audioError": audio.error ?? "", "rendering": audio.rendering,
            "ambientLevel": energy.level, "ambientBass": energy.bass, "ambientBeat": energy.transient,
            "position": position(), "updatedAt": Date().timeIntervalSince1970
        ]
        var diagnostic = state
        diagnostic["roomID"] = roomID
        diagnostic["backendHost"] = credentials?.baseURL.host()
        diagnostic["queueVersion"] = queueVersion
        diagnostic["renderedPosition"] = audio.renderedPosition() ?? -1
        diagnostic["correctionCount"] = audio.correctionCount
        diagnostic["lastCorrectionMS"] = audio.lastCorrectionMS
        diagnostic["clockOffsetMS"] = serverOffset
        diagnostic["localPeerCount"] = hybrid.peers.count
        diagnostic["audioSource"] = hybrid.lastAudioSource
        #if os(iOS)
        diagnostic["applicationState"] = UIApplication.shared.applicationState.rawValue
        diagnostic["idleTimerDisabled"] = UIApplication.shared.isIdleTimerDisabled
        #endif
        if let data = try? JSONSerialization.data(withJSONObject: diagnostic, options: [.sortedKeys]) {
            try? data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("syncbeats-native-playback-state.json"), options: .atomic)
        }
        #endif
    }

    private func synchronizeAudio() {
        guard playOnThisDevice, !localAudioSuspended else { audio.pause(); return }
        guard let credentials, let track = currentTrack else { audio.reset(); return }
        audio.onLoaded = { [weak self] key, duration in
            guard let self, self.currentTrackURL.map(YouTubeIdentity.key(for:)) == key else { return }
            self.measuredDurations[key] = duration
            self.recordPlaybackState()
            if !self.isLocalMode {
                self.emit("room:clientReady", ["isReady": true, "trackUrl": self.currentTrackURL ?? ""])
            }
            self.followAudio()
        }
        audio.onFailure = { [weak self] message in
            self?.errorMessage = message
            self?.recordPlaybackState()
            if self?.isLocalMode == false {
                self?.emit("playback:blocked", ["blocked": true])
            }
        }
        audio.onEnded = { [weak self] in
            guard let self, self.isPlaying else { return }
            self.finishedTrack = self.currentTrack
            if self.isLocalMode {
                self.handleLocalTrackEnded()
                return
            }
            if self.preparingSequence && self.autoplayEnabled && self.repeatMode != "track",
               let current = self.currentTrack,
               let index = self.queue.firstIndex(where: { $0.id == current.id }),
               index == self.queue.count - 1 {
                self.waitingForSequenceTrackID = current.id
            }
            NativeDiagnostics.info("Playback", "Sending track completion to room")
            self.emit("playback:ended", ["trackUrl": self.currentTrackURL ?? "", "playbackInstanceId": self.playbackInstanceID ?? ""])
        }
        if audio.failedKey == YouTubeIdentity.key(for: track.trackUrl) { return }
        audio.prepare(track: track, baseURL: credentials.baseURL)
        if audio.loadedKey == YouTubeIdentity.key(for: track.trackUrl) {
            if !isLocalMode {
                // Reconnect resets server readiness flags even when our file is still loaded.
                if let local = participants.first(where: { $0.id == socket?.sid }), !local.isReady {
                    emit("room:clientReady", ["isReady": true, "trackUrl": currentTrackURL ?? ""])
                } else if let local = participants.first(where: { $0.id == socket?.sid }), local.isBlocked == true {
                    emit("playback:blocked", ["blocked": false])
                }
            }
            followAudio()
        }
    }

    private func announceAudioOutputs() {
        guard !isLocalMode, let roomID, socket?.status == .connected else { return }
        socket?.emit("room:updateDevice", ["roomId": roomID, "deviceName": NativeDevice.name, "deviceType": NativeDevice.type,
                                          "audioOutputs": audio.outputs.filter { $0.output.type != .builtIn }.map { $0.output.announcement }] as [String: Any])
    }

    private func followAudio(force: Bool = false) {
        guard canControl, playOnThisDevice, !localAudioSuspended else { audio.pause(); return }
        if !isLocalMode, let local = participants.first(where: { $0.id == socket?.sid }) { audio.setVolume(local.volume ?? 100) }
        let playing = isPlaying && !pendingPlay
        let newInstance = playing && (playbackInstanceID != audioPlaybackInstanceID || playbackEpoch != audioPlaybackEpoch)
        if playing { audioPlaybackInstanceID = playbackInstanceID; audioPlaybackEpoch = playbackEpoch }
        audio.follow(playing: playing, position: position(), delay: secondsUntilStart,
                     hardSeekMS: syncParameters.hardSeekMS, force: force || newInstance)
    }

    private func startClockSync() {
        clockTask?.cancel(); driftTask?.cancel()
        syncProbes.removeAll()
        clockTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.syncSamples = []
                let parameters = self?.syncParameters ?? .forRTT(0)
                for _ in 0..<parameters.samples {
                    guard !Task.isCancelled, let self, self.socket?.status == .connected else { return }
                    self.syncSequence += 1
                    let seq = self.syncSequence, sent = NativeClockStamp.now()
                    self.syncProbes = self.syncProbes.filter { sent.uptime - $0.value.uptime < 5 }
                    self.syncProbes[seq] = sent
                    self.socket?.emit("sync:ping", ["t0": sent.wallMS, "seq": seq])
                    try? await Task.sleep(for: .milliseconds(parameters.gapMS))
                }
                try? await Task.sleep(for: .milliseconds(parameters.resyncMS))
            }
        }
        driftTask = Task { [weak self] in
            while !Task.isCancelled {
                let delay = self?.syncParameters.driftMS ?? 600
                try? await Task.sleep(for: .milliseconds(delay))
                guard !Task.isCancelled, let self else { return }
                let now = NativeClockStamp.now()
                if self.lastLocalClock?.isFresh(at: now, maxAge: 18) != true { self.serverOffset = self.cloudOffset }
                self.followAudio()
                self.recordRenderedListen()
                self.reportTelemetry(at: now)
                self.recordPlaybackState()
            }
        }
    }

    private func recordRenderedListen() {
        guard isPlaying, !pendingPlay, !localAudioSuspended, let credentials, let track = currentTrack,
              lastLoggedTrackID != track.id, let videoID = YouTubeIdentity.id(in: track.trackUrl),
              audio.loadedKey == YouTubeIdentity.key(for: track.trackUrl),
              let position = audio.renderedPosition(maxSampleAge: 0.5), position >= 2 else { return }
        lastLoggedTrackID = track.id
        let active = generation
        Task {
            do {
                try await RoomHomeAPI(credentials: credentials, http: http).logListen(track, youtubeID: videoID)
                guard generation == active, lastLoggedTrackID == track.id else { return }
                let result = RoomSearchResult(url: "https://www.youtube.com/watch?v=\(videoID)", title: track.title,
                                              thumbnail: track.thumbnail, albumArt: track.albumArt,
                                              uploaderName: track.artist, duration: track.durationSec)
                listeningHistory = Array(([result] + listeningHistory.filter { $0.id != result.id }).prefix(20))
            } catch { NativeDiagnostics.failure("History", "Save listen", error: error) }
        }
    }

    private func receiveClock(_ pong: [String: Any]) {
        let now = NativeClockStamp.now()
        guard let seq = pong["seq"] as? Int, let probe = syncProbes.removeValue(forKey: seq), seq > lastPongSequence,
              pong["t0"] as? Double == probe.wallMS, now.uptime - probe.uptime < 5,
              let t1 = pong["t1"] as? Double, let t2 = pong["t2"] as? Double, t1.isFinite, t2.isFinite else { return }
        let elapsed = (now.uptime - probe.uptime) * 1000
        let handling = t2 - t1
        guard (0...elapsed).contains(handling) else { return }
        lastPongSequence = seq
        let rtt = elapsed - handling
        cloudNetwork.record(rtt, at: now.uptime)
        guard probe.isFresh(at: now, maxAge: 5) else { return }
        guard rtt <= syncParameters.gateMS else {
            syncParameters = .forRTT(cloudNetwork.metrics(at: now.uptime, maxAge: 30)?.rttMS ?? rtt)
            return
        }
        let hadClock = lastCloudClock?.isFresh(at: now, maxAge: 30) == true
        if !hadClock { syncSamples.removeAll() }
        let offset = ((t1 - probe.wallMS) + (t2 - (probe.wallMS + elapsed))) / 2
        syncSamples.append((offset, rtt))
        let byDelay = syncSamples.sorted { $0.rtt < $1.rtt }
        let candidates = byDelay.prefix((byDelay.count + 1) / 2)
        let median = NativeNetworkSamples.median(candidates.map(\.offset)) ?? offset
        cloudOffset = hadClock ? cloudOffset * 0.7 + median * 0.3 : median
        cloudUncertainty = candidates.last.map { $0.rtt / 2 } ?? rtt / 2
        lastCloudClock = now
        if lastLocalClock?.isFresh(at: now, maxAge: 18) != true { serverOffset = cloudOffset }
        syncParameters = .forRTT(cloudNetwork.metrics(at: now.uptime, maxAge: 30)?.rttMS ?? rtt)
    }

    private func resetTelemetry() {
        cloudNetwork = NativeNetworkSamples()
        participantTelemetry.removeAll()
        syncProbes.removeAll()
        syncSamples.removeAll()
        syncParameters = .forRTT(0)
        cloudOffset = 0
        cloudUncertainty = 0
        serverOffset = 0
        lastCloudClock = nil
        lastLocalClock = nil
        lastQualityReport = -.infinity
        reportedPlaybackEpoch = nil
    }

    private func playbackAlignment(at now: NativeClockStamp) -> NativePlaybackAlignment? {
        let localClockIsFresh = lastLocalClock?.isFresh(at: now, maxAge: 18) == true
        guard canControl, isPlaying, !pendingPlay, !localAudioSuspended, let epoch = playbackEpoch,
              localClockIsFresh || lastCloudClock?.isFresh(at: now, maxAge: 30) == true,
              let rendered = audio.renderedPosition(maxSampleAge: 0.25) else { return nil }
        let offset = localClockIsFresh ? serverOffset : cloudOffset
        let expected = (now.wallMS + offset - epoch) / 1000
        guard expected >= playbackOffset + 0.25,
              duration.map({ expected < $0 }) ?? true else { return nil }
        let alignment = NativePlaybackAlignment(epoch: epoch, errorMS: (rendered - expected) * 1000)
        return alignment.valid ? alignment : nil
    }

    private func reportTelemetry(at now: NativeClockStamp) {
        let timeSinceReport = now.uptime - lastQualityReport
        guard canControl, timeSinceReport >= 2,
              let metrics = cloudNetwork.metrics(at: now.uptime, maxAge: 24),
              let jitter = metrics.jitterMS else { return }
        let playback = playbackAlignment(at: now)
        guard timeSinceReport >= 8 || playback?.epoch != reportedPlaybackEpoch else { return }
        lastQualityReport = now.uptime
        reportedPlaybackEpoch = playback?.epoch
        var telemetry: [String: Any] = ["network": ["rttMS": metrics.rttMS, "jitterMS": jitter]]
        if let playback {
            telemetry["playback"] = ["epoch": playback.epoch, "errorMS": playback.errorMS]
        }
        // Keep the existing one-way estimates for the web UI and server scheduling.
        emit("sync:stats", ["latency": metrics.rttMS / 2, "jitter": jitter / 2, "nativeTelemetry": telemetry])
    }

    private func receiveTelemetry(_ message: [String: Any]) {
        guard canControl, let id = message["socketId"] as? String, id != ownSocketID,
              participants.contains(where: { $0.id == id }) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if let payload = message["nativeTelemetry"] as? [String: Any],
           let data = try? JSONSerialization.data(withJSONObject: payload),
           let value = try? JSONDecoder().decode(NativeParticipantTelemetry.self, from: data),
           value.network.valid, value.playback?.valid ?? true {
            participantTelemetry[id] = (.measured(value), now)
            return
        }
        if let previous = participantTelemetry[id], case .measured = previous.value, now - previous.uptime <= 20 { return }
        // Older servers forward only these two fields. The producers don't agree on RTT units.
        if let data = try? JSONSerialization.data(withJSONObject: message),
           let value = try? JSONDecoder().decode(LegacyParticipantTelemetry.self, from: data), value.valid {
            participantTelemetry[id] = (.legacy(value), now)
        }
    }

    func deviceTelemetry(for id: String) -> RoomDeviceTelemetry {
        guard canControl else { return RoomDeviceTelemetry() }
        let now = NativeClockStamp.now()
        if id == ownSocketID {
            let network = cloudNetwork.metrics(at: now.uptime, maxAge: 30)
            return RoomDeviceTelemetry(path: network == nil ? nil : "Cloud", network: network,
                                       playbackError: playbackAlignment(at: now)?.errorMS)
        }
        let peer = hybrid.peers.first(where: { $0.id == id })
        let lan = peer?.metrics(at: now.uptime)
        let report = participantTelemetry[id].flatMap { now.uptime - $0.uptime <= 20 ? $0 : nil }
        var telemetry = RoomDeviceTelemetry(path: lan == nil ? nil : "LAN", network: lan)
        var cloudPlayback: NativePlaybackAlignment?
        var cloudUptime = -Double.infinity
        switch report?.value {
        case .measured(let value):
            if lan == nil {
                telemetry.path = "Cloud"
                telemetry.network = value.network
            }
            cloudPlayback = value.playback
            cloudUptime = report?.uptime ?? cloudUptime
        case .legacy(let value) where lan == nil:
            telemetry.path = "Cloud · basic report"
            telemetry.legacyNetwork = value
        default: break
        }
        if isPlaying, !pendingPlay, let epoch = playbackEpoch {
            let probeUptime = peer?.network.lastUptime ?? -.infinity
            let playback = now.uptime - probeUptime <= 14 && probeUptime >= cloudUptime ? peer?.playback : cloudPlayback
            if playback?.epoch == epoch { telemetry.playbackError = playback?.errorMS }
        }
        return telemetry
    }

    /// Calls and route loss suspend only this output. Room state stays authoritative.
    func suspendLocalAudio() { localAudioSuspended = true; audio.reset() }
    func resumeLocalAudio() {
        guard localAudioSuspended else { return }
        localAudioSuspended = false
        retryAudio() // Rebuild the route, then follow the current server position.
    }
    /// AirPlay-style per-device output toggle: keeps this device connected to the room
    /// while silencing local speakers and letting other room devices play without waiting.
    func setPlayOnThisDevice(_ enabled: Bool) {
        guard playOnThisDevice != enabled else { return }
        playOnThisDevice = enabled
        if !enabled {
            audio.pause()
            if !isLocalMode && connection == .connected {
                emit("playback:blocked", ["blocked": true, "muted": true])
            }
            statusMessage = "Audio off on \(NativeDevice.thisDevice)"
        } else {
            localAudioSuspended = false
            if !isLocalMode && connection == .connected {
                emit("playback:blocked", ["blocked": false, "muted": false])
            }
            synchronizeAudio()
            followAudio(force: true)
            statusMessage = "Playing on \(NativeDevice.thisDevice)"
        }
        recordPlaybackState()
    }
    /// Turn the shared room completely off to listen locally on this device, or rejoin.
    func setLocalMode(_ enabled: Bool) {
        guard isLocalMode != enabled else { return }
        if enabled {
            let currentPos = position()
            clockTask?.cancel(); clockTask = nil
            driftTask?.cancel(); driftTask = nil
            hybrid.stop()
            resetTelemetry()
            if let roomID, socket?.status == .connected { socket?.emit("room:leave", ["roomId": roomID]) }
            socket?.removeAllHandlers()
            manager?.disconnect()
            socket = nil
            manager = nil
            participants = []
            roomInstanceID = nil
            queueVersion = nil
            connection = .idle
            serverOffset = 0
            isLocalMode = true
            supportsAutoplay = true
            serverHasCurrentTrack = currentTrack != nil
            playbackOffset = currentPos
            positionAtReceipt = currentPos
            receivedAt = Date()
            pendingPlay = false
            if isPlaying {
                playbackEpoch = Date().timeIntervalSince1970 * 1000 - currentPos * 1000
                playbackInstanceID = UUID().uuidString
            } else {
                playbackEpoch = nil
                playbackInstanceID = nil
            }
            localCanonicalQueue = shuffle ? nil : queue
            startLocalLoop()
            synchronizeAudio()
            if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
            statusMessage = "Room off · playing locally"
            recordPlaybackState()
        } else {
            localLoopTask?.cancel(); localLoopTask = nil
            localAutoplayTask?.cancel(); localAutoplayTask = nil
            localCanonicalQueue = nil
            isLocalMode = false
            statusMessage = "Reconnecting to room…"
            if let credentials {
                connect(credentials)
            }
        }
    }
    func play() {
        guard canControl, currentTrack != nil else { return }
        if isLocalMode {
            localAudioSuspended = false
            if !isPlaying {
                isPlaying = true
                pendingPlay = false
                playbackEpoch = Date().timeIntervalSince1970 * 1000 - playbackOffset * 1000
                playbackInstanceID = UUID().uuidString
                synchronizeAudio()
                followAudio(force: true)
                recordPlaybackState()
            }
            return
        }
        if !serverHasCurrentTrack, let track = currentTrack { jump(to: track); return }
        resumeLocalAudio()
        if !isPlaying && !pendingPlay { emit("playback:play") }
    }
    func pause() {
        waitingForSequenceTrackID = nil
        localAutoplayTask?.cancel(); localAutoplayTask = nil
        if isLocalMode {
            if isPlaying {
                let currentPos = position()
                playbackOffset = currentPos
                positionAtReceipt = currentPos
                receivedAt = Date()
                isPlaying = false
                pendingPlay = false
                playbackEpoch = nil
                playbackInstanceID = nil
                followAudio()
                recordPlaybackState()
            }
            return
        }
        if isPlaying || pendingPlay { emit("playback:pause") }
    }
    func togglePlayback() {
        guard currentTrack != nil else { return }
        if isLocalMode {
            if isPlaying { pause() } else { play() }
            return
        }
        if !serverHasCurrentTrack, let track = currentTrack { jump(to: track); return }
        if localAudioSuspended { play(); return }
        NativeDiagnostics.info("Playback", isPlaying || pendingPlay ? "Request pause" : "Request play")
        emit(PlaybackCommand.toggle(playing: isPlaying, pending: pendingPlay))
    }
    func next() {
        waitingForSequenceTrackID = nil
        if isLocalMode { advanceLocalTrack(manual: true); return }
        emit("playback:next")
    }
    func previous() {
        waitingForSequenceTrackID = nil
        if isLocalMode { stepBackLocalTrack(); return }
        emit("playback:prev")
    }
    func jump(to track: RoomTrack) {
        librarySequenceGeneration = UUID()
        preparingSequence = false
        waitingForSequenceTrackID = nil
        requestJump(to: track)
    }
    private func requestJump(to track: RoomTrack) {
        if !serverHasCurrentTrack { finishedTrack = nil }
        if isLocalMode {
            activateLocalTrack(id: track.id, autoplay: true)
            return
        }
        NativeDiagnostics.info("Playback", "Request track selection")
        emit("playback:jumpTo", ["trackId": track.id])
    }
    func remove(_ track: RoomTrack) {
        if isLocalMode { removeLocalTrack(id: track.id); return }
        emit("room:removeFromQueue", ["itemId": track.id])
    }
    func toggleShuffle() {
        if isLocalMode { toggleLocalShuffle(); return }
        NativeDiagnostics.info("Playback", "Request shuffle \(!shuffle)")
        emit("room:toggleShuffle", ["shuffle": !shuffle])
    }
    func cycleRepeat() {
        let next = repeatMode == "off" ? "all" : repeatMode == "all" ? "track" : "off"
        if isLocalMode {
            repeatMode = next
            recordPlaybackState()
            return
        }
        NativeDiagnostics.info("Playback", "Request repeat \(next)")
        emit("room:toggleRepeat", ["repeatMode": next])
    }
    func toggleAutoplay() {
        guard canControl, supportsAutoplay else { return }
        if isLocalMode {
            autoplayEnabled.toggle()
            if autoplayEnabled && isPlaying && upcoming.isEmpty && repeatMode == "off" {
                triggerLocalAutoplay(playOnCompletion: false)
            }
            recordPlaybackState()
            return
        }
        emit("room:toggleAutoplay", ["autoplay": !autoplayEnabled])
    }
    func setParticipantVolume(_ value: Double, socketID: String) {
        guard value.isFinite else { return }
        if isLocalMode {
            if socketID == ownSocketID || ownSocketID == nil { audio.setVolume(value) }
            return
        }
        emit("room:setParticipantVolume", ["targetSocketId": socketID, "volume": min(max(value.rounded(), 0), 100)])
    }
    func setSpeakerVolume(_ value: Double, outputID: String, socketID: String) {
        if socketID == ownSocketID || isLocalMode {
            audio.setOutputVolume(value, outputID: outputID)
        } else {
            emit("room:setAudioOutputVolume", ["targetSocketId": socketID, "outputId": outputID, "volume": value])
        }
    }
    func seek(to seconds: Double) {
        guard seconds.isFinite, let duration else { return }
        let clamped = min(max(0, seconds), duration)
        if isLocalMode {
            let replay = !isPlaying && (audio.completed || position() >= duration - 0.1)
            playbackOffset = clamped
            positionAtReceipt = clamped
            receivedAt = Date()
            if isPlaying || replay {
                isPlaying = true
                pendingPlay = false
                playbackEpoch = Date().timeIntervalSince1970 * 1000 - clamped * 1000
                playbackInstanceID = UUID().uuidString
                synchronizeAudio()
            }
            followAudio(force: true)
            recordPlaybackState()
            return
        }
        NativeDiagnostics.info("Playback", "Request seek at \(String(format: "%.2f", seconds))s")
        let replay = !isPlaying && (audio.completed || position() >= duration - 0.1)
        if !serverHasCurrentTrack, let track = currentTrack { jump(to: track) }
        emit("playback:seek", ["position": clamped * 1000])
        if replay && serverHasCurrentTrack { emit("playback:play") }
    }

    var visibleQueue: [RoomTrack] { currentTrack.map { [$0] + upcoming } ?? queue }

    func queuedTrack(for result: RoomSearchResult) -> RoomTrack? {
        let identity = YouTubeIdentity.id(in: result.url)
        return queue.first { $0.trackUrl == result.url || (identity != nil && YouTubeIdentity.id(in: $0.trackUrl) == identity) }
    }

    func loadMusicInterests() async {
        guard let credentials else { return }
        let active = generation
        let requestID = UUID(); musicInterestsGeneration = requestID
        isLoadingMusicInterests = true; musicInterestsError = nil
        defer { if musicInterestsGeneration == requestID { isLoadingMusicInterests = false } }
        do {
            let api = RoomHomeAPI(credentials: credentials, http: http)
            async let catalog = api.musicCatalog()
            async let feed = api.musicFeed()
            let result = try await (catalog, feed)
            guard generation == active, musicInterestsGeneration == requestID, !Task.isCancelled else { return }
            musicCatalog = result.0; musicFeed = result.1
            NativeDiagnostics.info("Recommendations", "Catalog and feed loaded")
        } catch {
            NativeDiagnostics.failure("Recommendations", "Load interests", error: error)
            if generation == active, musicInterestsGeneration == requestID, !Task.isCancelled { musicInterestsError = error.localizedDescription }
        }
    }
    func saveMusicInterests(_ taste: MusicTaste) async {
        await changeMusicInterests { api in try await api.saveTaste(taste) }
    }
    func resetMusicInterests() async { await changeMusicInterests { api in try await api.resetTaste() } }
    func musicFeedback(_ artistID: String, kind: String) async {
        await changeMusicInterests { api in try await api.feedback(artistID: artistID, kind: kind) }
    }
    func recordMusicOpen(_ artistID: String) async {
        guard let credentials else { return }
        try? await RoomHomeAPI(credentials: credentials, http: http).feedback(artistID: artistID, kind: "OPEN")
    }
    private func changeMusicInterests(_ action: (RoomHomeAPI) async throws -> Void) async {
        guard let credentials, !isSavingMusicInterests else { return }
        let active = generation
        isSavingMusicInterests = true; musicInterestsError = nil
        defer { if generation == active { isSavingMusicInterests = false } }
        do {
            try await action(RoomHomeAPI(credentials: credentials, http: http))
            guard generation == active, !Task.isCancelled else { return }
            await loadMusicInterests()
        } catch { if generation == active, !Task.isCancelled { musicInterestsError = error.localizedDescription } }
    }

    func loadDiscovery(_ genre: DiscoveryGenre, refresh: Bool = false) async {
        let requestID = UUID()
        discoveryGeneration = requestID
        discoveryError = nil
        guard let credentials else { return }
        if !refresh, let cached = discoveryCache[genre] { recommendations = cached; isLoadingDiscovery = false; return }
        let active = generation
        recommendations = []
        isLoadingDiscovery = true
        defer { if discoveryGeneration == requestID { isLoadingDiscovery = false } }
        do {
            let results = try await RoomHomeAPI(credentials: credentials, http: http).discovery(genre)
            guard generation == active, discoveryGeneration == requestID, !Task.isCancelled else { return }
            discoveryCache[genre] = results
            recommendations = results
        } catch {
            if generation == active, discoveryGeneration == requestID, !Task.isCancelled { discoveryError = error.localizedDescription }
        }
    }

    func songsForHome(query: String) async throws -> [RoomSearchResult] {
        guard let credentials else { return [] }
        return try await RoomHomeAPI(credentials: credentials, http: http).suggestions(for: query)
    }

    func loadListeningHistory() async {
        guard let credentials else { return }
        let active = generation
        isLoadingHistory = true
        historyError = nil
        defer { if generation == active { isLoadingHistory = false } }
        do {
            let results = try await RoomHomeAPI(credentials: credentials, http: http).recentActivity()
            guard generation == active, !Task.isCancelled else { return }
            listeningHistory = results.songs
            recentSearches = results.searches
        } catch { if generation == active, !Task.isCancelled { historyError = error.localizedDescription } }
    }

    func reorder(_ track: RoomTrack, to index: Int) async {
        let firstUpcoming = currentTrack.flatMap { current in queue.firstIndex(where: { $0.id == current.id }) }.map { $0 + 1 } ?? 0
        guard canControl, !isReordering,
              let original = queue.firstIndex(where: { $0.id == track.id }),
              original >= firstUpcoming, index >= firstUpcoming, index < queue.count, original != index else { return }
        if isLocalMode {
            let moved = queue.remove(at: original)
            queue.insert(moved, at: index)
            reindexLocalQueue()
            if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
            statusMessage = "Moved \(track.title) in the queue"
            return
        }
        guard let credentials else { return }
        let active = generation
        isReordering = true
        defer { if generation == active { isReordering = false } }
        do {
            try await RoomHomeAPI(credentials: credentials, http: http).reorder(itemID: track.id, newIndex: index)
            guard generation == active, !Task.isCancelled else { return }
            statusMessage = "Moved \(track.title) in the queue"
            resync()
        } catch { if generation == active, !Task.isCancelled { errorMessage = error.localizedDescription } }
    }

    func move(_ track: RoomTrack, by delta: Int) async {
        guard let index = queue.firstIndex(where: { $0.id == track.id }) else { return }
        await reorder(track, to: index + delta)
    }

    /// Prepare the visible library sequence before starting, so a short song can advance.
    func playLibrary(_ song: NativeLibrarySong, in songs: [NativeLibrarySong],
                     syncShuffleMode: Bool? = nil,
                     resolve: ((NativeLibrarySong) async throws -> NativeLibrarySong)? = nil) async {
        guard let selected = song.result else { return }
        let following = songs.firstIndex(where: { $0.id == song.id })
            .map { Array(songs.dropFirst($0 + 1)) } ?? []
        await playSequence(selected, following: following, syncShuffleMode: syncShuffleMode,
                           readyResult: { $0.result },
                           resolve: { next in
            if let result = next.result { return result }
            return try await resolve?(next).result
        })
    }

    func play(_ result: RoomSearchResult, in context: [RoomSearchResult] = []) async {
        let following = context.firstIndex(where: { $0.id == result.id })
            .map { Array(context.dropFirst($0 + 1)) } ?? []
        await playSequence(result, following: following, syncShuffleMode: nil,
                           readyResult: { $0 }, resolve: { $0 })
    }

    private func playSequence<Song>(_ selected: RoomSearchResult, following: [Song],
                                    syncShuffleMode: Bool? = nil,
                                    readyResult: (Song) -> RoomSearchResult?,
                                    resolve: (Song) async throws -> RoomSearchResult?) async {
        guard !preparingLibraryPlayback, let credentials, canControl else { return }
        let active = generation, sequence = UUID()
        librarySequenceGeneration = sequence
        preparingLibraryPlayback = true
        preparingSequence = !following.isEmpty
        waitingForSequenceTrackID = nil
        errorMessage = nil
        statusMessage = "Preparing playback…"
        func isCurrent() -> Bool { generation == active && librarySequenceGeneration == sequence && canControl && !Task.isCancelled }
        defer {
            if generation == active && librarySequenceGeneration == sequence {
                preparingLibraryPlayback = false
                preparingSequence = false
                waitingForSequenceTrackID = nil
            }
        }
        if isLocalMode {
            await playSequenceLocal(selected, following: following, syncShuffleMode: syncShuffleMode,
                                    readyResult: readyResult, resolve: resolve)
            return
        }
        do {
            let api = RoomHomeAPI(credentials: credentials, http: http)
            if let syncShuffleMode, self.shuffle != syncShuffleMode {
                emit("room:toggleShuffle", ["shuffle": syncShuffleMode])
            }
            let hadCurrent = currentTrack != nil
            let selectedTrack = try await api.enqueue(selected, mode: hadCurrent ? "next" : nil)
            guard isCurrent() else { return }
            let initialQueue = try await api.queue()
            guard isCurrent() else { return }
            guard let initialIndex = initialQueue.firstIndex(where: { $0.id == selectedTrack.id }) else { throw AuthFailure.invalidResponse }
            let currentIdx = initialQueue.firstIndex(where: { $0.isCurrent == true }) ?? -1
            let firstUpcoming = currentIdx >= 0 ? min(initialQueue.count - 1, currentIdx + 1) : initialQueue.count - 1
            if initialIndex != firstUpcoming {
                let target = initialIndex < firstUpcoming ? currentIdx : firstUpcoming
                if target >= 0 && target < initialQueue.count && target != initialIndex {
                    try await api.reorder(itemID: selectedTrack.id, newIndex: target)
                }
            }
            guard isCurrent() else { return }
            requestJump(to: selectedTrack)
            preparingLibraryPlayback = false
            statusMessage = "Playing your selection"

            var existingByKey: [String: String] = [:]
            for track in initialQueue {
                let key = YouTubeIdentity.key(for: track.trackUrl)
                if existingByKey[key] == nil { existingByKey[key] = track.id }
            }
            var queuedIDs: Set<String> = [selectedTrack.id]
            var queuedKeys: Set<String> = [YouTubeIdentity.key(for: selected.url)]
            var queuedCount = 1
            var skipped = 0
            var pendingBatch: [RoomSearchResult] = []
            let verifyLiveQueue = following.count <= 40

            func moveExistingToEnd(_ trackID: String) async throws {
                if verifyLiveQueue {
                    let currentQueue = try await api.queue()
                    guard isCurrent() else { return }
                    guard let itemIndex = currentQueue.firstIndex(where: { $0.id == trackID }) else { throw AuthFailure.invalidResponse }
                    let targetIndex = currentQueue.count - 1
                    if itemIndex != targetIndex { try await api.reorder(itemID: trackID, newIndex: targetIndex) }
                } else {
                    try await api.reorder(itemID: trackID, newIndex: max(initialQueue.count + queuedCount, 10_000))
                }
                guard isCurrent() else { return }
                if waitingForSequenceTrackID != nil && autoplayEnabled {
                    waitingForSequenceTrackID = nil
                    if let track = queue.first(where: { $0.id == trackID }) {
                        requestJump(to: track)
                    } else {
                        let currentQueue = try await api.queue()
                        guard isCurrent() else { return }
                        if let track = currentQueue.first(where: { $0.id == trackID }) { requestJump(to: track) }
                    }
                }
                queuedIDs.insert(trackID)
                queuedCount += 1
                statusMessage = "Playing your selection · \(queuedCount) songs queued"
            }

            func flushBatch() async {
                guard !pendingBatch.isEmpty, isCurrent() else { return }
                let batch = pendingBatch
                pendingBatch.removeAll()
                do {
                    if batch.count == 1 {
                        let item = try await api.enqueue(batch[0])
                        guard isCurrent() else { return }
                        if queuedIDs.contains(item.id) { return }
                        let currentQueue = try await api.queue()
                        guard isCurrent() else { return }
                        guard let itemIndex = currentQueue.firstIndex(where: { $0.id == item.id }) else { throw AuthFailure.invalidResponse }
                        let targetIndex = currentQueue.count - 1
                        if itemIndex != targetIndex { try await api.reorder(itemID: item.id, newIndex: targetIndex) }
                        guard isCurrent() else { return }
                        if waitingForSequenceTrackID != nil && autoplayEnabled {
                            waitingForSequenceTrackID = nil
                            requestJump(to: item)
                        }
                        queuedIDs.insert(item.id)
                        queuedCount += 1
                    } else {
                        try await api.enqueueSequence(batch)
                        guard isCurrent() else { return }
                        if waitingForSequenceTrackID != nil && autoplayEnabled {
                            let currentQueue = try await api.queue()
                            guard isCurrent() else { return }
                            if let current = currentQueue.first(where: { $0.id == selectedTrack.id }) ?? currentQueue.first(where: { $0.isCurrent == true }),
                               let currentIndex = currentQueue.firstIndex(where: { $0.id == current.id }),
                               currentIndex + 1 < currentQueue.count {
                                waitingForSequenceTrackID = nil
                                requestJump(to: currentQueue[currentIndex + 1])
                            }
                        }
                        queuedCount += batch.count
                    }
                    statusMessage = "Playing your selection · \(queuedCount) songs queued"
                } catch {
                    guard isCurrent() else { return }
                    skipped += batch.count
                    NativeDiagnostics.failure("Playback", "Prepare following songs", error: error)
                }
            }

            for next in following {
                guard isCurrent() else { return }
                if let ready = readyResult(next) {
                    let key = YouTubeIdentity.key(for: ready.url)
                    if !queuedKeys.insert(key).inserted { continue }
                    if let existingID = existingByKey[key] {
                        if queuedIDs.contains(existingID) { continue }
                        await flushBatch()
                        guard isCurrent() else { return }
                        do { try await moveExistingToEnd(existingID) }
                        catch {
                            guard isCurrent() else { return }
                            skipped += 1
                            NativeDiagnostics.failure("Playback", "Prepare following song", error: error)
                        }
                    } else if YouTubeIdentity.id(in: ready.url) != nil {
                        pendingBatch.append(ready)
                        if pendingBatch.count >= 100 { await flushBatch() }
                    } else {
                        await flushBatch()
                        guard isCurrent() else { return }
                        pendingBatch.append(ready)
                        await flushBatch()
                    }
                } else {
                    await flushBatch()
                    guard isCurrent() else { return }
                    do {
                        guard let result = try await resolve(next) else { skipped += 1; continue }
                        guard isCurrent() else { return }
                        let key = YouTubeIdentity.key(for: result.url)
                        if !queuedKeys.insert(key).inserted { continue }
                        if let existingID = existingByKey[key] {
                            if queuedIDs.contains(existingID) { continue }
                            try await moveExistingToEnd(existingID)
                        } else {
                            let item = try await api.enqueue(result)
                            guard isCurrent() else { return }
                            if queuedIDs.contains(item.id) { continue }
                            let currentQueue = try await api.queue()
                            guard isCurrent() else { return }
                            guard let itemIndex = currentQueue.firstIndex(where: { $0.id == item.id }) else { throw AuthFailure.invalidResponse }
                            // Append unresolved future songs after the prepared queue,
                            // preserving any order the listener changed while loading.
                            let targetIndex = currentQueue.count - 1
                            if itemIndex != targetIndex { try await api.reorder(itemID: item.id, newIndex: targetIndex) }
                            guard isCurrent() else { return }
                            // A short song can finish while the next source is resolving.
                            // Resume only this still-current sequence, never a paused or replaced one.
                            if waitingForSequenceTrackID != nil && autoplayEnabled {
                                waitingForSequenceTrackID = nil
                                requestJump(to: item)
                            }
                            queuedIDs.insert(item.id)
                            queuedCount += 1
                            statusMessage = "Playing your selection · \(queuedCount) songs queued"
                        }
                    } catch {
                        guard isCurrent() else { return }
                        skipped += 1
                        NativeDiagnostics.failure("Playback", "Prepare following song", error: error)
                    }
                }
            }
            await flushBatch()
            guard isCurrent() else { return }
            if skipped > 0 { statusMessage = "\(queuedCount) songs queued · \(skipped) unavailable" }
            NativeDiagnostics.info("Playback", "Prepared playback sequence: \(queuedCount) songs")
        } catch {
            guard isCurrent() else { return }
            errorMessage = error.localizedDescription
            NativeDiagnostics.failure("Playback", "Start selected song", error: error)
            resync()
        }
    }

    func search() async {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let requestID = UUID()
        searchGeneration = requestID
        searchResults = []
        guard !query.isEmpty, let credentials else { isSearching = false; return }
        guard query.count <= 200 else { isSearching = false; errorMessage = "Keep your search under 200 characters."; return }
        isSearching = true
        errorMessage = nil
        defer { if searchGeneration == requestID { isSearching = false } }
        do {
            var url = URLComponents(url: credentials.baseURL.appendingPathComponent("rooms/\(credentials.roomID)/youtube-search"), resolvingAgainstBaseURL: false)!
            url.queryItems = [URLQueryItem(name: "q", value: query)]
            let data = try await request(url: url.url!, credentials: credentials)
            guard searchGeneration == requestID, !Task.isCancelled else { return }
            searchResults = try JSONDecoder().decode([RoomSearchResult].self, from: data)
            if musicFeed?.profile.useActivity == true && !query.lowercased().hasPrefix("http") {
                recentSearches = Array(([query] + recentSearches.filter { $0.caseInsensitiveCompare(query) != .orderedSame }).prefix(10))
            }
            Task { try? await RoomHomeAPI(credentials: credentials, http: http).logSearch(query) }
        } catch { if searchGeneration == requestID { errorMessage = error.localizedDescription } }
    }

    func add(_ result: RoomSearchResult) async {
        await enqueue(result, startPlayback: false)
    }

    private func enqueue(_ result: RoomSearchResult, startPlayback: Bool) async {
        guard canControl, let credentials, !addingURLs.contains(result.url) else { return }
        if isLocalMode {
            let item = enqueueLocal(result)
            statusMessage = "Added \(result.title) to local queue"
            if startPlayback { jump(to: item) }
            return
        }
        let active = generation
        addingURLs.insert(result.url)
        errorMessage = nil
        defer { if generation == active { addingURLs.remove(result.url) } }
        do {
            let item = try await RoomHomeAPI(credentials: credentials, http: http).enqueue(result)
            guard generation == active else { return }
            statusMessage = "Added \(result.title) to the room"
            if startPlayback { jump(to: item) }
            resync()
        } catch { if generation == active { errorMessage = error.localizedDescription } }
    }

    // MARK: - Local Mode Engine

    private func startLocalLoop() {
        localLoopTask?.cancel()
        localLoopTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, let self, self.isLocalMode else { return }
                self.followAudio()
                self.recordRenderedListen()
                self.recordPlaybackState()
            }
        }
    }

    private func makeLocalTrack(_ result: RoomSearchResult) -> RoomTrack {
        let yt = YouTubeIdentity.id(in: result.url)
        let trackUrl = yt.map { "youtube:\($0)" } ?? result.url
        return RoomTrack(id: UUID().uuidString, trackUrl: trackUrl, title: result.title,
                         artist: result.uploaderName, thumbnail: result.thumbnail, albumArt: result.albumArt,
                         durationSec: result.duration, isCurrent: false, queueIndex: queue.count, playedAt: nil)
    }

    @discardableResult
    private func enqueueLocal(_ result: RoomSearchResult, insertNext: Bool = false) -> RoomTrack {
        let key = YouTubeIdentity.key(for: result.url)
        if let existing = queue.first(where: { YouTubeIdentity.key(for: $0.trackUrl) == key }) {
            return existing
        }
        let item = makeLocalTrack(result)
        if insertNext, let current = currentTrack, let idx = queue.firstIndex(where: { $0.id == current.id }) {
            queue.insert(item, at: idx + 1)
        } else {
            queue.append(item)
        }
        localCanonicalQueue?.append(item)
        reindexLocalQueue()
        if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
        return item
    }

    private func reindexLocalQueue() {
        let currentID = currentTrack?.id ?? queue.first(where: { $0.isCurrent == true })?.id
        queue = queue.enumerated().map { idx, item in
            var copy = item
            copy = RoomTrack(id: item.id, trackUrl: item.trackUrl, title: item.title, artist: item.artist,
                             thumbnail: item.thumbnail, albumArt: item.albumArt, durationSec: item.durationSec,
                             isCurrent: item.id == currentID, queueIndex: idx, playedAt: item.playedAt)
            return copy
        }
    }

    private func activateLocalTrack(id: String, autoplay: Bool) {
        guard let targetIdx = queue.firstIndex(where: { $0.id == id }) else { return }
        let nowMs = Date().timeIntervalSince1970 * 1000
        if let cur = currentTrack, let curIdx = queue.firstIndex(where: { $0.id == cur.id }), curIdx != targetIdx {
            let item = queue[curIdx]
            queue[curIdx] = RoomTrack(id: item.id, trackUrl: item.trackUrl, title: item.title, artist: item.artist,
                                      thumbnail: item.thumbnail, albumArt: item.albumArt, durationSec: item.durationSec,
                                      isCurrent: false, queueIndex: curIdx, playedAt: item.playedAt ?? nowMs)
        }
        let target = queue[targetIdx]
        queue = queue.enumerated().map { idx, item in
            RoomTrack(id: item.id, trackUrl: item.trackUrl, title: item.title, artist: item.artist,
                      thumbnail: item.thumbnail, albumArt: item.albumArt, durationSec: item.durationSec,
                      isCurrent: idx == targetIdx, queueIndex: idx, playedAt: item.playedAt)
        }
        currentTrackURL = target.trackUrl
        serverHasCurrentTrack = true
        finishedTrack = nil
        playbackOffset = 0
        positionAtReceipt = 0
        receivedAt = Date()
        isPlaying = autoplay
        pendingPlay = false
        playbackEpoch = autoplay ? nowMs : nil
        playbackInstanceID = autoplay ? UUID().uuidString : nil
        synchronizeAudio()
        followAudio(force: true)
        if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
        if autoplay && upcoming.isEmpty && autoplayEnabled && repeatMode == "off" {
            triggerLocalAutoplay(playOnCompletion: false)
        }
        recordPlaybackState()
    }

    private func removeLocalTrack(id: String) {
        guard let idx = queue.firstIndex(where: { $0.id == id }) else { return }
        let wasCurrent = queue[idx].isCurrent == true
        queue.remove(at: idx)
        localCanonicalQueue?.removeAll { $0.id == id }
        if !wasCurrent {
            reindexLocalQueue()
            if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
            return
        }
        if queue.isEmpty {
            currentTrackURL = nil; serverHasCurrentTrack = false; isPlaying = false; playbackEpoch = nil; playbackOffset = 0; audio.reset()
        } else {
            let nextIdx = min(idx, queue.count - 1)
            activateLocalTrack(id: queue[nextIdx].id, autoplay: isPlaying)
        }
    }

    private func toggleLocalShuffle() {
        shuffle.toggle()
        if shuffle {
            localCanonicalQueue = queue
            let curIdx = currentTrack.flatMap { cur in queue.firstIndex(where: { $0.id == cur.id }) } ?? -1
            let head = Array(queue.prefix(curIdx + 1))
            var tail = Array(queue.dropFirst(curIdx + 1))
            tail.shuffle()
            queue = head + tail
        } else if let canonical = localCanonicalQueue {
            let existingIDs = Set(queue.map(\.id))
            let canonicalIDs = Set(canonical.map(\.id))
            let extras = queue.filter { !canonicalIDs.contains($0.id) }
            queue = canonical.filter { existingIDs.contains($0.id) } + extras
            localCanonicalQueue = nil
        }
        reindexLocalQueue()
        if let credentials { audio.prefetch(track: upcoming.first, baseURL: credentials.baseURL) }
        recordPlaybackState()
    }

    private func advanceLocalTrack(manual: Bool) {
        if !manual && repeatMode == "track", let cur = currentTrack {
            activateLocalTrack(id: cur.id, autoplay: true)
            return
        }
        let curIdx = currentTrack.flatMap { cur in queue.firstIndex(where: { $0.id == cur.id }) } ?? -1
        if curIdx + 1 < queue.count {
            activateLocalTrack(id: queue[curIdx + 1].id, autoplay: true)
            return
        }
        if repeatMode == "all", !queue.isEmpty {
            queue = queue.enumerated().map { idx, item in
                RoomTrack(id: item.id, trackUrl: item.trackUrl, title: item.title, artist: item.artist,
                          thumbnail: item.thumbnail, albumArt: item.albumArt, durationSec: item.durationSec,
                          isCurrent: false, queueIndex: idx, playedAt: nil)
            }
            if shuffle { queue.shuffle() }
            activateLocalTrack(id: queue[0].id, autoplay: true)
            return
        }
        if !manual && autoplayEnabled && repeatMode == "off" {
            isPlaying = false
            playbackEpoch = nil
            playbackOffset = duration ?? position()
            positionAtReceipt = playbackOffset
            recordPlaybackState()
            triggerLocalAutoplay(playOnCompletion: true)
            return
        }
        isPlaying = false
        playbackEpoch = nil
        playbackOffset = duration ?? position()
        positionAtReceipt = playbackOffset
        recordPlaybackState()
    }

    private func stepBackLocalTrack() {
        guard !queue.isEmpty else { return }
        let curIdx = currentTrack.flatMap { cur in queue.firstIndex(where: { $0.id == cur.id }) } ?? 0
        if curIdx > 0 {
            activateLocalTrack(id: queue[curIdx - 1].id, autoplay: true)
        } else if repeatMode == "all" {
            activateLocalTrack(id: queue[queue.count - 1].id, autoplay: true)
        } else {
            activateLocalTrack(id: queue[0].id, autoplay: true)
        }
    }

    private func handleLocalTrackEnded() {
        if !autoplayEnabled {
            isPlaying = false
            playbackEpoch = nil
            playbackOffset = duration ?? position()
            positionAtReceipt = playbackOffset
            recordPlaybackState()
            return
        }
        if waitingForSequenceTrackID != nil && upcoming.isEmpty {
            isPlaying = false
            playbackEpoch = nil
            return
        }
        advanceLocalTrack(manual: false)
    }

    private func triggerLocalAutoplay(playOnCompletion: Bool) {
        guard isLocalMode, autoplayEnabled, repeatMode == "off", upcoming.isEmpty, let credentials else { return }
        localAutoplayTask?.cancel()
        let active = generation
        let seed = currentTrack
        localAutoplayTask = Task { [weak self] in
            guard let self else { return }
            let api = RoomHomeAPI(credentials: credentials, http: self.http)
            var queries: [String] = []
            var feed = self.musicFeed
            if feed == nil { feed = try? await api.musicFeed() }
            if let feed {
                queries.append(contentsOf: feed.sections.flatMap(\.picks).prefix(8).map(\.query))
            }
            if let artist = seed?.artist, !artist.isEmpty {
                queries.insert("\(artist) songs", at: 0)
            }
            for item in self.listeningHistory.prefix(4) {
                if let artist = item.uploaderName, !artist.isEmpty { queries.append("\(artist) songs") }
            }
            if queries.isEmpty { queries = ["chill indie electronic soul music"] }
            let chosenQuery = queries.randomElement() ?? queries[0]
            let candidates = (try? await api.suggestions(for: chosenQuery)) ?? []
            guard !Task.isCancelled, self.generation == active, self.isLocalMode, self.autoplayEnabled, self.repeatMode == "off", self.upcoming.isEmpty else { return }
            let existing = Set(self.queue.map { YouTubeIdentity.key(for: $0.trackUrl) })
            let picks = candidates.shuffled().filter { !existing.contains(YouTubeIdentity.key(for: $0.url)) }.prefix(2)
            var firstAdded: RoomTrack?
            for pick in picks {
                let added = self.enqueueLocal(pick)
                if firstAdded == nil { firstAdded = added }
            }
            if playOnCompletion, let firstAdded {
                self.activateLocalTrack(id: firstAdded.id, autoplay: true)
            }
        }
    }

    private func playSequenceLocal<Song>(_ selected: RoomSearchResult, following: [Song],
                                         syncShuffleMode: Bool?,
                                         readyResult: (Song) -> RoomSearchResult?,
                                         resolve: (Song) async throws -> RoomSearchResult?) async {
        guard !preparingLibraryPlayback, canControl else { return }
        let active = generation, sequence = UUID()
        librarySequenceGeneration = sequence
        preparingLibraryPlayback = true
        preparingSequence = !following.isEmpty
        waitingForSequenceTrackID = nil
        errorMessage = nil
        func isCurrent() -> Bool { generation == active && librarySequenceGeneration == sequence && isLocalMode && !Task.isCancelled }
        defer {
            if generation == active && librarySequenceGeneration == sequence {
                preparingLibraryPlayback = false
                preparingSequence = false
                waitingForSequenceTrackID = nil
            }
        }
        if let syncShuffleMode, self.shuffle != syncShuffleMode { toggleLocalShuffle() }
        let selectedTrack = enqueueLocal(selected, insertNext: currentTrack != nil)
        activateLocalTrack(id: selectedTrack.id, autoplay: true)
        preparingLibraryPlayback = false
        statusMessage = "Playing locally"
        var queuedCount = 1
        for next in following {
            guard isCurrent() else { return }
            let resolved: RoomSearchResult?
            if let ready = readyResult(next) { resolved = ready }
            else { resolved = try? await resolve(next) }
            guard isCurrent(), let result = resolved else { continue }
            let item = enqueueLocal(result)
            if waitingForSequenceTrackID != nil && autoplayEnabled {
                waitingForSequenceTrackID = nil
                activateLocalTrack(id: item.id, autoplay: true)
            }
            queuedCount += 1
            statusMessage = "Playing locally · \(queuedCount) songs queued"
        }
    }

    private func request(url: URL, credentials: RoomCredentials, body: [String: Any]? = nil) async throws -> Data {
        var request = URLRequest(url: url)
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue(credentials.deviceID, forHTTPHeaderField: "x-device-id")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await NativeDiagnostics.data(for: request, using: http,
            operation: NativeDiagnostics.operation(method: request.httpMethod ?? "GET", path: url.path))
        guard let response = response as? HTTPURLResponse else { throw AuthFailure.invalidResponse }
        guard (200..<300).contains(response.statusCode) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw AuthFailure.response(response.statusCode, message ?? "The request couldn't be completed. Please try again.")
        }
        return data
    }
}
