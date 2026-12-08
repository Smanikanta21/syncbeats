import SwiftUI
import Charts

struct RoomPlaybackGraph: View {
    let room: RoomSession
    let palette: NativePalette
    @State private var samples: [Sample] = []
    @State private var members: Set<String> = []

    private struct Sample: Identifiable {
        let date: Date
        let spread: Double
        var id: Date { date }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let latest = samples.last, room.isPlaying, members.isSubset(of: Set(room.participants.map(\.id))) {
                HStack {
                    Text("Playback alignment").font(.subheadline.weight(.medium))
                    Spacer()
                    Text("\(latest.spread.formatted(.number.precision(.fractionLength(0)))) ms")
                        .font(.caption.monospacedDigit())
                }
                Chart(samples) { sample in
                    LineMark(x: .value("Time", sample.date), y: .value("Spread (ms)", sample.spread))
                    PointMark(x: .value("Time", sample.date), y: .value("Spread (ms)", sample.spread)).symbolSize(6)
                }
                .chartXScale(domain: latest.date.addingTimeInterval(-60)...latest.date)
                .chartYScale(domain: 0...max(25, samples.map(\.spread).max() ?? 25))
                .chartXAxis(.hidden).foregroundStyle(palette.gold).frame(height: 64)
                Text("Estimated gap between devices · last minute").font(.caption2).foregroundStyle(palette.secondary)
            }
        }
        .task(id: room.isPlaying && !room.pendingPlay && room.canControl && room.participants.count >= 2) {
            samples.removeAll()
            guard room.isPlaying, !room.pendingPlay, room.canControl, room.participants.count >= 2 else { return }
            while !Task.isCancelled {
                let readings = room.participants.compactMap { participant -> (String, Double)? in
                    guard participant.isBlocked != true else { return nil }
                    return room.deviceTelemetry(for: participant.id).playbackError.map { (participant.id, $0) }
                }
                let ids = Set(readings.map { $0.0 })
                if members != ids { samples.removeAll(); members = ids }
                let errors = readings.map { $0.1 }
                if ids.count >= 2, let high = errors.max(), let low = errors.min() {
                    let now = Date()
                    samples.removeAll { now.timeIntervalSince($0.date) > 60 }
                    samples.append(Sample(date: now, spread: high - low))
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
}
