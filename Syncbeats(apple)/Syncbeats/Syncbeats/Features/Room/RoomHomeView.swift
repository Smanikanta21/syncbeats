import SwiftUI

struct RoomHomeView: View {
    @Bindable var room: RoomSession
    let palette: NativePalette
    var onRefresh: () async -> Void
    var isRefreshing: Bool
    var onSaveSong: ((RoomSearchResult) -> Void)? = nil
    var savedSongIDs: Set<String> = []
    var librarySongs: [NativeLibrarySong] = []
    var accountID = ""
    @State private var chart: [WorldwideSong] = []
    @State private var chartFailed = false
    @State private var suggestedSongs: [RoomSearchResult] = []
    @State private var genre = DiscoveryGenre.all
    @State private var didSearch = false
    @State private var submittedQuery = ""
    @FocusState private var searchFocused: Bool

    var body: some View {
        GeometryReader { geometry in
            let inset: CGFloat = geometry.size.width < 600 ? 16 : 24
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    searchField(compact: geometry.size.width < 420)
                    Button { Task { await onRefresh() } } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.subheadline)
                            .frame(width: 44, height: 44)
                            .background(palette.panel, in: RoundedRectangle(cornerRadius: 10))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(NativeButtonStyle(palette: palette))
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(isRefreshing)
                    .accessibilityLabel("Refresh Home and Library")
                    .help("Refresh Home and Library · ⌘R")
                }
                .padding(.horizontal, inset)
                .padding(.vertical, 12)
                ScrollView {
                    VStack(alignment: .leading, spacing: 28) {
                        if searchFocused && room.searchQuery.isEmpty { searchSuggestions }
                        else if didSearch { searchResults(width: geometry.size.width - 2 * inset) }
                        else { discoveryFeed(compact: geometry.size.height < 480, narrow: geometry.size.width < 470) }
                    }.padding(.horizontal, inset).padding(.top, 4).padding(.bottom, 28)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                #if os(iOS)
                .scrollDismissesKeyboard(.interactively)
                .refreshable { await onRefresh() }
                #endif
            }
        }
        .task(id: room.roomID) { if room.musicFeed == nil { await room.loadMusicInterests() } }
        .task(id: room.roomID) { await room.loadListeningHistory() }
        .task { await loadChart() }
        .task(id: suggestionQueries) {
            suggestedSongs = []
            let queries = suggestionQueries
            guard !queries.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            var groups: [[RoomSearchResult]] = []
            for query in queries {
                guard !Task.isCancelled else { return }
                groups.append((try? await room.songsForHome(query: query)) ?? [])
            }
            guard !Task.isCancelled else { return }
            var seen = Set<String>()
            suggestedSongs = (0..<6).flatMap { index in groups.compactMap { $0.indices.contains(index) ? $0[index] : nil } }
                .filter { seen.insert($0.id).inserted }
        }
        .onChange(of: room.searchQuery) { _, value in if value.isEmpty { didSearch = false } }
        .background {
            Button("Find music") { searchFocused = true }.keyboardShortcut("k", modifiers: .command)
                .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
        }
    }

    private func searchField(compact: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.secondary)
            TextField(compact ? "Search music" : "Search songs or artists", text: $room.searchQuery).textFieldStyle(.plain)
                .font(.system(size: 14)).focused($searchFocused).onSubmit(runSearch)
                #if os(iOS)
                .submitLabel(.search)
                #endif
                .accessibilityLabel("Search songs or artists")
            if !room.searchQuery.isEmpty {
                Button { room.searchQuery = ""; didSearch = false; searchFocused = true } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(palette.quiet).accessibilityLabel("Clear search")
            } else {
                #if os(macOS)
                if !compact { Text("⌘ K").font(.system(size: 11)).foregroundStyle(palette.quiet) }
                #endif
            }
            Button(action: runSearch) {
                Group {
                    if compact { Image(systemName: "arrow.right") }
                    else { Text(room.isSearching ? "Searching…" : "Search") }
                }
                .font(.subheadline.weight(.medium))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(NativeButtonStyle(palette: palette))
            .foregroundStyle(palette.gold)
            .accessibilityLabel(room.isSearching ? "Searching" : "Search")
            .disabled(room.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || room.isSearching || !room.canControl)
        }.padding(.leading, 12).padding(.trailing, 4).background(palette.panel, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(searchFocused ? palette.gold : palette.line))
    }

    private var searchHistory: [String] {
        room.musicFeed?.profile.useActivity == true ? room.recentSearches : []
    }

    private var suggestionQueries: [String] {
        let profile = room.musicFeed?.profile
        var candidates = [searchHistory.first]
        if profile?.useActivity == true {
            candidates.append(room.listeningHistory.first?.uploaderName?.replacingOccurrences(of: " - Topic", with: ""))
        }
        candidates.append(librarySongs.first?.artist)
        if profile?.onboardingStatus == "COMPLETE" {
            candidates.append(room.musicFeed?.sections.first?.picks.first?.query)
        }
        var seen = Set<String>()
        return Array(candidates.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !$0.lowercased().hasPrefix("http") && seen.insert($0.lowercased()).inserted }.prefix(2))
    }

    private func loadChart() async {
        chartFailed = false
        do { chart = try await WorldwideSongs.shared.load() }
        catch { if !Task.isCancelled { chartFailed = true } }
    }

    private var searchSuggestions: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(!searchHistory.isEmpty ? "Recent searches" : !librarySongs.isEmpty ? "From your library" : "Deezer · Top Worldwide")
                    .font(.headline)
                Spacer()
                Button("Done") { searchFocused = false }.buttonStyle(.plain)
            }
            if !searchHistory.isEmpty {
                ForEach(searchHistory, id: \.self) { suggestion($0, icon: "clock") }
            } else if !librarySongs.isEmpty {
                ForEach(Array(librarySongs.prefix(8))) { suggestion("\($0.title) \($0.artist)", icon: "music.note") }
            } else {
                ForEach(Array(chart.prefix(8))) { suggestion($0.query, icon: "globe") }
                if chart.isEmpty { chartStatus }
            }
        }
    }

    private func suggestion(_ query: String, icon: String) -> some View {
        Button { room.searchQuery = query; runSearch() } label: {
            Label(query, systemImage: icon).lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!room.canControl)
    }

    @ViewBuilder private var chartStatus: some View {
        if chartFailed { retryState("The worldwide chart is unavailable.") { await loadChart() } }
        else { NativeLoader(title: "Loading worldwide songs", palette: palette, compact: true) }
    }

    private struct Tile: Identifiable {
        let id: String
        let title: String
        let artist: String
        let artworkRequest: DiscoverySongArtworkRequest
        let playable: RoomSearchResult?
    }

    private var rankedSongs: [RoomSearchResult] {
        let learns = room.musicFeed?.profile.useActivity == true
        let listens = learns ? room.listeningHistory : []
        let played = Set(listens.map(\.id))
        let artists = Set((listens.compactMap(\.uploaderName) + librarySongs.prefix(20).map(\.artist))
            .map { $0.lowercased().replacingOccurrences(of: " - topic", with: "") })
        let searches = searchHistory.prefix(10).map { $0.lowercased() }
        let scored = suggestedSongs.enumerated().map { index, song in
            let artist = (song.uploaderName ?? "").lowercased().replacingOccurrences(of: " - topic", with: "")
            let description = song.title.lowercased() + " " + artist
            let matches = searches.filter { description.contains($0) }.count
            let score = matches * 2 + (artists.contains(artist) ? 1 : 0) - (played.contains(song.id) ? 30 : 0)
            return (index: index, song: song, score: score)
        }
        return scored.sorted { $0.score == $1.score ? $0.index < $1.index : $0.score > $1.score }.map(\.song)
    }

    private func songBento(narrow: Bool) -> some View {
        let picks = rankedSongs.prefix(3).map {
            Tile(id: $0.id, title: $0.title, artist: $0.uploaderName ?? "",
                 artworkRequest: $0.discoveryArtworkRequest, playable: $0)
        }
        let worldwide = chart.prefix(3).map {
            Tile(id: String($0.id), title: $0.title, artist: $0.artist.name,
                 artworkRequest: .init(title: $0.title, artist: $0.artist.name,
                                       album: .init(title: $0.title, artist: $0.artist.name, suppliedURL: $0.album.cover_medium),
                                       thumbnail: nil),
                 playable: nil)
        }
        let tiles = picks.isEmpty ? worldwide : picks
        let reversed = accountID.utf8.reduce(0) { ($0 + Int($1)) % 2 } == 1
        return VStack(alignment: .leading, spacing: 12) {
            Text(picks.isEmpty ? "Deezer · Top Worldwide" : "Songs for you")
                .font(.system(.title2, design: .serif)).accessibilityAddTraits(.isHeader)
            if let first = tiles.first {
                let hero = songTile(first, featured: true)
                let stack = VStack(spacing: 10) {
                    ForEach(tiles.dropFirst()) { songTile($0, featured: false) }
                }
                if narrow { hero; stack }
                else {
                    HStack(spacing: 10) {
                        if reversed && tiles.count > 1 { stack }
                        hero
                        if !reversed && tiles.count > 1 { stack }
                    }
                }
            } else { chartStatus }
        }
    }

    private func songTile(_ tile: Tile, featured: Bool) -> some View {
        Button {
            if let song = tile.playable { Task { await room.play(song, in: rankedSongs) } }
            else { room.searchQuery = "\(tile.title) \(tile.artist)"; runSearch() }
        } label: {
            HStack(spacing: 12) {
                DiscoveryArtwork(source: .song(tile.artworkRequest), palette: palette, radius: 8, glow: false)
                    .frame(width: featured ? 88 : 48, height: featured ? 88 : 48)
                VStack(alignment: .leading, spacing: 5) {
                    Text(tile.title).font(featured ? .system(.title3, design: .serif) : .headline).lineLimit(2)
                    Text(tile.artist).font(.caption).foregroundStyle(palette.secondary).lineLimit(1)
                }.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: tile.playable == nil ? "magnifyingglass" : "play.fill").foregroundStyle(palette.gold)
            }.padding(12).frame(maxWidth: .infinity, minHeight: featured ? 154 : 72)
                .background(featured ? palette.gold.opacity(0.13) : palette.panel, in: RoundedRectangle(cornerRadius: 14))
        }.buttonStyle(.plain).disabled(!room.canControl)
            .accessibilityLabel("\(tile.playable == nil ? "Find" : "Play") \(tile.title) by \(tile.artist)")
    }

    private func discoveryFeed(compact: Bool, narrow: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 16 : 28) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(DiscoveryGenre.allCases) { option in
                        Button(option.rawValue) { genre = option; room.searchQuery = option.query; runSearch() }.font(.system(size: 12))
                            .padding(.horizontal, 12).padding(.vertical, 8)
                            .background(genre == option ? palette.raised : .clear, in: Capsule())
                            .buttonStyle(NativeButtonStyle(palette: palette)).foregroundStyle(genre == option ? palette.text : palette.secondary)
                            .accessibilityAddTraits(genre == option ? .isSelected : [])
                    }
                }
            }
            songBento(narrow: narrow)
            if !room.listeningHistory.isEmpty || room.isLoadingHistory || room.historyError != nil {
                VStack(alignment: .leading, spacing: 18) {
                    Text("Recently played").font(.system(size: 21, weight: .medium, design: .serif))
                    if room.isLoadingHistory { NativeLoader(title: "Loading your history", palette: palette, compact: true) }
                    else if let error = room.historyError { retryState(error) { await room.loadListeningHistory() } }
                    else {
                        if let first = room.listeningHistory.first {
                            HStack(spacing: 18) {
                                DiscoveryArtwork(source: .song(first.discoveryArtworkRequest), palette: palette, radius: 8)
                                    .frame(width: compact ? 70 : 90, height: compact ? 70 : 90)
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(first.title).font(.system(.title2, design: .serif)).lineLimit(2)
                                    if let artist = first.uploaderName {
                                        Text(artist).font(.subheadline).foregroundStyle(palette.secondary).lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 0)
                                Button { Task { await room.play(first, in: room.listeningHistory) } } label: {
                                    Image(systemName: "play.fill").frame(width: 44, height: 44)
                                        .foregroundStyle(palette.buttonText).background(palette.gold, in: Circle())
                                }.buttonStyle(.plain).disabled(!room.canControl || room.addingURLs.contains(first.url))
                                    .accessibilityLabel("Play \(first.title) again")
                            }.padding(16).background(LinearGradient(colors: [palette.gold.opacity(0.18), palette.panel],
                                                                   startPoint: .leading, endPoint: .trailing),
                                                     in: RoundedRectangle(cornerRadius: 14))
                        }
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 260), spacing: 12)], spacing: 12) {
                            ForEach(Array(room.listeningHistory.dropFirst().prefix(5))) { result in recentRow(result) }
                        }
                    }
                }
            }
            MusicInterestsView(room: room, palette: palette) { query in
                room.searchQuery = query; runSearch()
            }
            if !room.recentRoomTracks.isEmpty {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Played in this room").font(.system(size: 21, weight: .medium, design: .serif))
                    ForEach(room.recentRoomTracks) { track in
                        HStack(spacing: 12) {
                            DiscoveryArtwork(source: .song(track.discoveryArtworkRequest), palette: palette, radius: 6).frame(width: 38, height: 38)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(track.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
                                Text(track.artistLabel).font(.system(size: 11)).foregroundStyle(palette.quiet)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            if room.queue.contains(where: { $0.id == track.id }) {
                                Button { room.jump(to: track) } label: { Image(systemName: "play.fill").frame(width: 30, height: 30) }
                                    .buttonStyle(NativeButtonStyle(palette: palette)).disabled(!room.canControl).accessibilityLabel("Play \(track.title) again")
                            }
                        }
                    }
                }
            }
        }
    }

    private func recentRow(_ result: RoomSearchResult) -> some View {
        HStack(spacing: 12) {
            DiscoveryArtwork(source: .song(result.discoveryArtworkRequest), palette: palette, radius: 6).frame(width: 42, height: 42)
            VStack(alignment: .leading, spacing: 4) {
                Text(result.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
                Text(result.uploaderName ?? "YouTube").font(.system(size: 11)).foregroundStyle(palette.quiet).lineLimit(1)
            }.frame(maxWidth: .infinity, alignment: .leading)
            Button { Task { await room.play(result, in: room.listeningHistory) } } label: { Image(systemName: "play.fill").frame(width: 30, height: 30) }
                .buttonStyle(NativeButtonStyle(palette: palette)).disabled(!room.canControl || room.addingURLs.contains(result.url))
                .accessibilityLabel("Play \(result.title) again")
        }.padding(12).background(palette.panel, in: RoundedRectangle(cornerRadius: 8))
    }
    private func searchResults(width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack {
                Text("Results for “\(submittedQuery)”").font(.system(size: 24, weight: .medium, design: .serif)).lineLimit(2)
                Spacer()
                Button("Back to home") { room.searchQuery = ""; didSearch = false }.buttonStyle(NativeButtonStyle(palette: palette))
            }
            if room.isSearching { NativeLoader(title: "Finding your track", detail: "Searching songs and artists", palette: palette).frame(maxWidth: .infinity, minHeight: 200) }
            else if room.searchResults.isEmpty { emptyState("No matches yet", detail: "Try another song title or artist.") }
            else {
                RoomSearchRecordings(tracks: room.searchResults, room: room, palette: palette, width: width,
                                     onSaveSong: onSaveSong, savedSongIDs: savedSongIDs)
            }
        }
    }
    private func emptyState(_ title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.system(size: 19, weight: .medium))
            Text(detail).font(.system(size: 13)).foregroundStyle(palette.secondary)
            Button("Find music") { searchFocused = true }.buttonStyle(NativeButtonStyle(palette: palette)).foregroundStyle(palette.gold)
        }.padding(24).frame(maxWidth: .infinity, alignment: .leading).background(palette.panel, in: RoundedRectangle(cornerRadius: 10))
    }
    private func retryState(_ message: String, action: @escaping () async -> Void) -> some View {
        HStack(spacing: 16) {
            Text(message).font(.system(size: 13)).foregroundStyle(palette.secondary).frame(maxWidth: .infinity, alignment: .leading)
            Button("Retry") { Task { await action() } }.buttonStyle(NativeButtonStyle(palette: palette))
        }.padding(20).background(palette.panel, in: RoundedRectangle(cornerRadius: 10))
    }
    private func runSearch() {
        guard room.canControl, !room.isSearching, !room.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        submittedQuery = room.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        searchFocused = false
        didSearch = true
        Task { await room.search() }
    }
}

struct RoomSearchRecordings: View {
    let tracks: [RoomSearchResult]
    let room: RoomSession
    let palette: NativePalette
    let width: CGFloat
    var onSaveSong: ((RoomSearchResult) -> Void)?
    var savedSongIDs: Set<String> = []

    var body: some View {
        if let first = tracks.first {
            if width >= 760 && tracks.count > 1 {
                HStack(alignment: .top, spacing: 24) {
                    sleeve(first).frame(width: min(width * 0.40, 450))
                    recordings
                }
            } else {
                VStack(alignment: .leading, spacing: 20) {
                    sleeve(first)
                    if tracks.count > 1 { recordings }
                }
            }
        }
    }

    private func sleeve(_ result: RoomSearchResult) -> some View {
        let size: CGFloat = width < 440 ? 94 : 156
        return VStack(alignment: .leading, spacing: 14) {
            Text("Top match").font(.subheadline.weight(.semibold)).foregroundStyle(palette.gold)
            ZStack(alignment: .leading) {
                ZStack {
                    Circle().fill(.black)
                    ForEach(1..<10) { index in
                        Circle().strokeBorder(.white.opacity(0.12), lineWidth: 0.8)
                            .padding(CGFloat(index) * size / 26)
                    }
                    Circle().fill(palette.gold).frame(width: size * 0.32)
                }.frame(width: size, height: size).offset(x: size * 0.49)
                DiscoveryArtwork(source: .song(result.discoveryArtworkRequest), palette: palette, radius: 3)
                    .frame(width: size, height: size).shadow(color: .black.opacity(0.25), radius: 4)
            }.frame(width: size * 1.49, height: size, alignment: .leading).accessibilityHidden(true)
            Text(result.title).font(.system(width < 440 ? .title2 : .largeTitle, design: .serif))
                .fixedSize(horizontal: false, vertical: true)
            Text(credit(result)).font(.subheadline).foregroundStyle(palette.secondary)
            HStack(spacing: 8) {
                Button { play(result) } label: {
                    Label("Play", systemImage: "play.fill").padding(.horizontal, 16).frame(minHeight: 44)
                        .foregroundStyle(palette.buttonText).background(palette.gold, in: Capsule())
                }.disabled(!room.canControl || room.addingURLs.contains(result.url))
                actions(result)
            }
        }.padding(width < 440 ? 16 : 24).frame(maxWidth: .infinity, alignment: .leading)
            .background(LinearGradient(colors: [palette.gold.opacity(0.2), palette.panel],
                                       startPoint: .topLeading, endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 18))
            .buttonStyle(.plain)
    }

    private var recordings: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("More recordings").font(.title3.weight(.medium)).padding(.bottom, 6)
            ForEach(tracks.dropFirst()) { result in
                HStack(spacing: 4) {
                    Button { play(result) } label: {
                        HStack(spacing: 10) {
                            DiscoveryArtwork(source: .song(result.discoveryArtworkRequest), palette: palette, radius: 5)
                                .frame(width: 48, height: 48)
                                .overlay(alignment: .bottomTrailing) {
                                    Image(systemName: "play.fill").font(.system(size: 9))
                                        .padding(4).foregroundStyle(.white).background(.black.opacity(0.8), in: Circle())
                                }
                            VStack(alignment: .leading, spacing: 4) {
                                Text(result.title).font(.headline).lineLimit(2)
                                Text(credit(result)).font(.caption).foregroundStyle(palette.secondary).lineLimit(2)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }.contentShape(Rectangle())
                    }.disabled(!room.canControl || room.addingURLs.contains(result.url))
                        .accessibilityLabel("Play \(result.title), \(credit(result))")
                    actions(result)
                }.padding(.vertical, 6)
                Divider()
            }
        }.buttonStyle(.plain)
    }

    private func credit(_ result: RoomSearchResult) -> String {
        [result.uploaderName, result.duration.map(playbackTime), "YouTube"].compactMap { $0 }.joined(separator: " · ")
    }

    private func play(_ result: RoomSearchResult) {
        Task { await room.play(result, in: tracks) }
    }

    @ViewBuilder private func actions(_ result: RoomSearchResult) -> some View {
        let queued = room.queuedTrack(for: result) != nil
        let adding = room.addingURLs.contains(result.url)
        Button { Task { await room.add(result) } } label: {
            Image(systemName: adding ? "hourglass" : queued ? "checkmark" : "plus")
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }.disabled(!room.canControl || queued || adding)
            .accessibilityLabel(queued ? "Already queued: \(result.title)" : "Add \(result.title) to queue")
            .help(queued ? "Already queued" : "Add to queue")
        if let onSaveSong {
            let saved = YouTubeIdentity.id(in: result.url).map(savedSongIDs.contains) ?? false
            Button { onSaveSong(result) } label: {
                Image(systemName: saved ? "bookmark.fill" : "bookmark").frame(width: 44, height: 44).contentShape(Rectangle())
            }.disabled(saved).accessibilityLabel(saved ? "Saved: \(result.title)" : "Save \(result.title) to Library")
                .help(saved ? "Saved to Library" : "Save to Library")
        }
    }
}
