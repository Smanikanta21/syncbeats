import Foundation

/// The playlist order is the provider's worldwide ranking.
nonisolated struct WorldwideSong: Decodable, Identifiable, Sendable {
    struct Artist: Decodable { let name: String }
    struct Album: Decodable { let cover_medium: URL? }
    let id: Int
    let title: String
    let artist: Artist
    let album: Album
    var query: String { "\(title) \(artist.name)" }
}

actor WorldwideSongs {
    static let shared = WorldwideSongs()
    private var cached: [WorldwideSong] = []
    private var fetchedAt = Date.distantPast
    private var pending: Task<[WorldwideSong], Error>?

    func findArtists(_ name: String) async throws -> [String] {
        struct Result: Decodable { let name: String }
        struct Page: Decodable { let data: [Result] }
        var url = URLComponents(string: "https://api.deezer.com/search/artist")!
        url.queryItems = [.init(name: "q", value: name), .init(name: "limit", value: "10")]
        guard let endpoint = url.url else { throw URLError(.badURL) }
        let (data, response) = try await URLSession.shared.data(from: endpoint)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        var seen = Set<String>()
        return try JSONDecoder().decode(Page.self, from: data).data.map(\.name)
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }

    func load() async throws -> [WorldwideSong] {
        if Date().timeIntervalSince(fetchedAt) < 3600 { return cached }
        if let pending { return try await pending.value }
        let task = Task {
            struct Page: Decodable { let data: [WorldwideSong] }
            let url = URL(string: "https://api.deezer.com/playlist/3155776842/tracks?limit=50")!
            let (data, response) = try await URLSession.shared.data(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            let songs = try JSONDecoder().decode(Page.self, from: data).data
            guard !songs.isEmpty else { throw URLError(.zeroByteResource) }
            return songs
        }
        pending = task
        defer { pending = nil }
        do {
            cached = try await task.value
            fetchedAt = Date()
            return cached
        } catch {
            if !cached.isEmpty { return cached }
            throw error
        }
    }
}
