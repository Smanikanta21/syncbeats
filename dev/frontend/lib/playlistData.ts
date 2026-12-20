export interface PlaylistSummary {
  id: string;
  name: string;
  coverUrl?: string | null;
  description?: string | null;
  sourceType: string;
  sourceId?: string | null;
  trackCount: number;
}

export const playlistSummaryForView = (playlist: PlaylistSummary) => ({
  ...playlist, source: 'SYNCBEATS', thumbnail: playlist.coverUrl, itemCount: playlist.trackCount,
});

export interface PlaylistTrackData {
  id?: string;
  title?: string;
  artist?: string;
  thumbnail?: string;
  resolvedYoutubeId?: string;
  youtubeId?: string;
  songId?: string;
  song?: { id?: string; youtubeId?: string; title?: string; artist?: string;
    youtubeThumbnail?: string; albumArt?: string; duration?: number };
}

export function playlistTracksForView(tracks: PlaylistTrackData[], fallbackThumbnail?: string | null) {
  return tracks.map(track => {
    const videoId = track.resolvedYoutubeId || track.song?.youtubeId || track.youtubeId;
    return { id: videoId || track.id || track.songId, playlistTrackId: track.id,
      title: track.title || track.song?.title, artist: track.artist || track.song?.artist,
      thumbnail: track.thumbnail || track.song?.youtubeThumbnail || track.song?.albumArt || fallbackThumbnail,
      duration: track.song?.duration || 0, dbSongId: track.song?.id,
      url: videoId ? `youtube:${videoId}` : undefined };
  });
}
