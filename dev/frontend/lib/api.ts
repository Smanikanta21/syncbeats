import { currentBrowserDevice } from "./browserDevice";
import type { RoomSnapshot, Participant, TrackQueueItem } from './types';
export type { Participant, TrackQueueItem } from './types';

export function getRestUrl(): string {
  if (typeof window !== 'undefined') {
    return '/api';
  }
  return getServerUrl();
}

export function getServerUrl(): string {
  // Next dev proxies HTTP; Socket.IO uses the backend on the current LAN host.
  if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
    if (process.env.NEXT_PUBLIC_PREVIEW_PRODUCTION === '1' && window.location.hostname === '127.0.0.1') {
      return 'https://api.syncbeats.in';
    }
    return `${window.location.protocol}//${window.location.hostname}:4000`;
  }
  if (typeof window !== 'undefined' && window.location.hostname) {
    if (window.location.hostname.includes('dev.syncbeats.in')) {
      return 'https://dev-api.syncbeats.in';
    }
    if (window.location.hostname.includes('syncbeats.in')) {
      return 'https://api.syncbeats.in';
    }
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      return `${window.location.protocol}//${window.location.hostname}:4000`;
    }
    if (process.env.NEXT_PUBLIC_SERVER_URL && process.env.NEXT_PUBLIC_SERVER_URL.trim() !== '') {
      return process.env.NEXT_PUBLIC_SERVER_URL.trim().replace(/\/+$/, '');
    }
    return `${window.location.protocol}//${window.location.hostname}:4000`;
  }
  if (process.env.INTERNAL_BACKEND_URL) {
    return process.env.INTERNAL_BACKEND_URL.trim().replace(/\/+$/, '');
  }
  if (process.env.NEXT_PUBLIC_SERVER_URL && process.env.NEXT_PUBLIC_SERVER_URL.trim() !== '') {
    return process.env.NEXT_PUBLIC_SERVER_URL.trim().replace(/\/+$/, '');
  }
  return 'https://api.syncbeats.in';
}

const DEVICE_STORAGE_KEY = 'sb_device_id';
const AUTH_COOKIE_KEY = 'sb_token';
const AUTH_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10; // 10 years

export function getDeviceId(): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const existing = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (existing) return existing;

    const generated = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem(DEVICE_STORAGE_KEY, generated);
    return generated;
  } catch {
    const memKey = '__sb_mem_device_id';
    const fallback = (globalThis as any)[memKey] ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    (globalThis as any)[memKey] = fallback;
    return fallback;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie.split(';').map((part) => part.trim());
  const match = parts.find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  return decodeURIComponent(match.slice(name.length + 1));
}

export function getAuthToken(): string | null {
  return readCookie(AUTH_COOKIE_KEY);
}

export function setAuthToken(token: string): void {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${AUTH_COOKIE_KEY}=${encodeURIComponent(token)}; Path=/; Max-Age=${AUTH_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

export function clearAuthToken(): void {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${AUTH_COOKIE_KEY}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function getToken(): string | null {
  return getAuthToken();
}

export class ApiError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = 'ApiError';
  }
}

let lastServerErrorDispatch = 0;

function notifyServerError(message: string) {
  const now = Date.now();
  if (typeof window !== 'undefined' && now - lastServerErrorDispatch > 10000) {
    lastServerErrorDispatch = now;
    window.dispatchEvent(new CustomEvent("syncbeats-server-error", { detail: { message } }));
  }
}

export async function request<T>(
  path: string,
  options: RequestInit = {},
  auth = false,
  timeoutMs?: number
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  const deviceId = getDeviceId();
  if (deviceId) headers['X-Device-Id'] = deviceId;
  if (currentBrowserDevice().name === 'iPad') headers['x-client-device'] = 'ipad';
  if (auth) {
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }
  const base = getRestUrl();
  const url = base === '/api'
    ? (path.startsWith('/api/') ? path : `/api${path.startsWith('/') ? path : '/' + path}`)
    : `${base}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers,
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs ?? 30000)])
        : AbortSignal.timeout(timeoutMs ?? 30000),
    });
  } catch (err: any) {
    if (options.signal?.aborted) throw err;
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      notifyServerError("SyncBeats Server is not responding");
      throw new ApiError("Server not responding — please check your connection and try again.", 0);
    }
    notifyServerError("Cannot reach SyncBeats Server");
    throw new ApiError("Cannot reach SyncBeats Server. Please check your network connection.", 0);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      notifyServerError("SyncBeats Server is temporarily unavailable");
    }
    const errorMsg = data.error ?? `HTTP ${res.status} ${res.statusText}`;
    throw new ApiError(errorMsg, res.status);
  }
  return data as T;
}

// ── Auth ──────────────────────────────────────────────────────────────────

export interface User {
  id:         string;
  name:       string;
  email:      string;
  auth_provider: 'LOCAL' | 'GOOGLE' | string;
  email_verified_at: string | null;
  created_at: string;
  settings?:  any;
}

export interface AuthResponse {
  user:  User;
  token: string;
  device: Device | null;
  needsDeviceRename: boolean;
}

export interface Device {
  id:           string;
  device_key:   string;
  name:         string;
  user_agent:   string | null;
  created_at:   string;
  updated_at:   string;
  last_seen_at: string;
}

export const authApi = {
  checkEmail: (email: string) =>
    request<{ exists: boolean }>('/auth/check-email', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  register: (name: string, email: string, password: string) =>
    request<{ ok: boolean }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    }),

  login: (email: string, password: string) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  googleLogin: (credential: string) =>
    request<AuthResponse>('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    }),

  resendVerification: (email: string) =>
    request<{ ok: boolean }>('/auth/verification/resend', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  verifyEmail: (token: string) =>
    request<AuthResponse>('/auth/verification/confirm', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  forgotPassword: (email: string) =>
    request<{ ok: boolean; devOtp?: string }>('/auth/password/forgot', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean }>('/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    }),

  resetPasswordWithOtp: (email: string, otp: string, password: string) =>
    request<{ ok: boolean }>('/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify({ email, otp, password }),
    }),

  verifyResetOtp: (email: string, otp: string) =>
    request<{ ok: boolean }>('/auth/password/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ email, otp }),
    }),

  updateProfile: (name: string) =>
    request<{ user: User }>('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }, true),

  updateSettings: (settings: any) =>
    request<{ user: User }>('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ settings }),
    }, true),

  me: () => request<AuthResponse>('/auth/me', {}, true, 10_000),
};

// ── Rooms ─────────────────────────────────────────────────────────────────

export interface RoomRecord {
  id:             string;
  host_id:        string;
  track_url:      string | null;
  playback_state: string;
  position_ms:    number;
  created_at:     string;
  ended_at:       string | null;
  shuffle:        boolean;
  repeat_mode:    string;
  is_private?:    boolean;
  participant_count?: number;
}

export interface OnlineRoomRecord {
  id: string;
  host_name: string;
  participant_count: number;
  is_playing: boolean;
}

export interface DeviceListResponse {
  devices: Device[];
}

export interface DeviceUpdateResponse {
  device: Device;
}

export interface DeviceReplaceResponse {
  device: Device;
}
export interface RoomDetailsResponse {
  db: RoomRecord | null;
  live: RoomSnapshot | null;
  participants: Participant[];
  queue: TrackQueueItem[];
}

export const usersApi = {
  search: async (query: string) => {
    return request<{users: {id: string, name: string, email: string}[]}>(`/users/search?q=${encodeURIComponent(query)}`, {}, true);
  }
};

export const roomsApi = {
  default: () =>
    request<{ roomId: string; createdAt: string; isNew?: boolean }>('/rooms/default', { method: 'POST', body: '{}' }, true),

  create: () =>
    request<{ roomId: string; createdAt: string }>('/rooms', { method: 'POST', body: '{}' }, true),

  invite: (roomId: string, targetUserId?: string, targetEmail?: string) =>
    request<{ success: boolean; inviteId: string }>(`/rooms/${roomId}/invite`, {
      method: 'POST',
      body: JSON.stringify({ targetUserId, targetEmail })
    }, true),

  get: (roomId: string) =>
    request<RoomDetailsResponse>(`/rooms/${roomId}`, {}, true),

  mine: () =>
    request<{ rooms: RoomRecord[] }>('/rooms/mine', {}, true),

  online: () =>
    request<{ rooms: OnlineRoomRecord[] }>('/rooms/online', {}, true),

  endSession: (roomId: string) =>
    request<{ ok: boolean }>(`/rooms/${roomId}`, { method: 'DELETE' }, true),

  changeHost: (roomId: string, newHostEmail: string) =>
    request<{ ok: boolean; roomId: string; newHostEmail: string }>(`/rooms/${roomId}/host`, {
      method: 'PATCH',
      body: JSON.stringify({ newHostEmail }),
    }, true),

  enqueueYoutube: (roomId: string, youtubeUrl: string, title?: string, metadata?: { artist?: string; thumbnail?: string; metadataSource?: 'library' }) =>
    request<any>(`/rooms/${roomId}/enqueue-youtube`, {
      method: 'POST',
      body: JSON.stringify({ youtubeUrl, title, ...metadata }),
    }, true),

  enqueueMagnet: (roomId: string, magnetUri: string, title?: string, artist?: string) =>
    request<any>(`/rooms/${roomId}/enqueue-magnet`, {
      method: 'POST',
      body: JSON.stringify({ magnetUri, title, artist }),
    }, true),

  reorderQueue: (roomId: string, itemId: string, newIndex: number) =>
    request<{ ok: boolean }>(`/rooms/${roomId}/queue/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ itemId, newIndex }),
    }, true),

  removeFromQueue: (roomId: string, itemId: string) =>
    request<any>(`/rooms/${roomId}/queue/${itemId}`, {
      method: 'DELETE',
    }, true),

  clearQueue: (roomId: string) =>
    request<any>(`/rooms/${roomId}/queue`, {
      method: 'DELETE',
    }, true),

  reset: (roomId: string) =>
    request<{ ok: boolean }>(`/rooms/${roomId}/reset`, {
      method: 'POST',
    }, true),

  resetRoom: (roomId: string) =>
    request<{ ok: boolean }>(`/rooms/${roomId}/reset`, {
      method: 'POST',
    }, true),

  searchYoutube: (roomId: string, query: string, signal?: AbortSignal) =>
    request<any[]>(`/rooms/${roomId}/youtube-search?q=${encodeURIComponent(query)}`, { signal }, true, 10000),

  searchLocalSongs: (query: string, signal?: AbortSignal) =>
    request<{ results: any[] }>(`/search/songs?q=${encodeURIComponent(query)}`, { signal }, true, 6000),

  async searchSpotifyPlaylists(query: string, signal?: AbortSignal): Promise<any[]> {
    try {
      const data = await request<{ playlists: any[] }>(`/spotify/search?q=${encodeURIComponent(query)}`, { signal }, false, 6000);
      return data.playlists || [];
    } catch {
      return [];
    }
  },

  async getUserSpotifyPlaylists(): Promise<any[]> {
    try {
      const data = await request<{ playlists: any[] }>('/spotify/my-playlists', {}, true);
      return (data.playlists || []).map((p: any) => ({
        id: p.id,
        name: p.name,
        coverUrl: p.coverUrl,
        trackCount: p.tracks?.length || 0,
        tracks: p.tracks || [],
        owner: 'SyncBeats',
      }));
    } catch {
      return [];
    }
  },

  getPlaylist: (id: string) => request<any>(`/api/playlists/${id}`, {}, true),
  updatePlaylist: (id: string, data: { name?: string, coverUrl?: string }) => request<{ playlist: any }>(`/api/playlists/${id}`, { method: 'PUT', body: JSON.stringify(data) }, true),
  deletePlaylist: (id: string) => request<{ ok: boolean }>(`/api/playlists/${id}`, { method: 'DELETE' }, true),

  suggestYoutube: (query: string, signal?: AbortSignal) =>
    request<string[]>(`/rooms/youtube/suggest?q=${encodeURIComponent(query)}`, { signal }, true, 4000),
};

export const youtubeApi = {
  getStatus: () => request<{ connected: boolean }>('/youtube/status', {}, true),
  getConnectUrl: () => `${getServerUrl()}/youtube/auth?token=${getAuthToken()}`,
  disconnect: () => request<{ ok: boolean }>('/youtube/disconnect', { method: 'DELETE' }, true),
  getUserYoutubePlaylists: async (): Promise<any[]> => {
    try {
      const data = await request<{ playlists: any[] }>('/youtube/library', {}, true);
      return data.playlists || [];
    } catch {
      return [];
    }
  },
  getPlaylistItems: async (playlistId: string): Promise<any[]> => {
    try {
      const data = await request<{ tracks: any[] }>(`/youtube/playlistItems?playlistId=${playlistId}`, {}, true);
      return data.tracks || [];
    } catch {
      return [];
    }
  },
  addToPlaylist: (playlistId: string, videoId: string) =>
    request<{ success: boolean; item: any }>('/youtube/playlistItems', {
      method: 'POST',
      body: JSON.stringify({ playlistId, videoId })
    }, true),
};

export const accountPlaylistsApi = {
  summaries: () => request<{ playlists: import('./playlistData').PlaylistSummary[] }>('/api/playlists', {}, true),
  addTrack: (playlistId: string, data: { youtubeId: string; title: string; artist?: string; thumbnail?: string; duration?: number }) =>
    request<{ ok: boolean }>(`/api/playlists/${playlistId}/tracks`, { method: 'POST', body: JSON.stringify(data) }, true),
};

export const spotifyApi = {
  getStatus: () => request<{ connected: boolean }>('/spotify/status', {}, true),
  getConnectUrl: () => `${getServerUrl()}/spotify/auth?token=${getAuthToken()}`,
  disconnect: () => request<{ ok: boolean }>('/spotify/disconnect', { method: 'DELETE' }, true),
  getUserSpotifyPlaylists: async (): Promise<any[]> => {
    try {
      const data = await request<{ playlists: any[] }>('/spotify/my-playlists', {}, true);
      return (data.playlists || []).map((p: any) => ({
        id: p.id,
        name: p.name,
        coverUrl: p.coverUrl,
        trackCount: p.tracks?.length || 0,
        tracks: p.tracks || [],
        owner: 'SyncBeats',
      }));
    } catch {
      return [];
    }
  },
  getAccountPlaylists: async (): Promise<any[]> => {
    try {
      const data = await request<{ playlists: any[] }>('/spotify/playlists', {}, true);
      return data.playlists || [];
    } catch {
      return [];
    }
  },
};

export const devicesApi = {
  mine: () => request<DeviceListResponse>('/devices/mine', {}, true),

  rename: (deviceId: string, name: string) =>
    request<DeviceUpdateResponse>(`/devices/${deviceId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }, true),

  remove: (deviceId: string) =>
    request<{ ok: boolean }>(`/devices/${deviceId}`, {
      method: 'DELETE',
    }, true),

  replace: (targetDeviceId: string) =>
    request<DeviceReplaceResponse>('/devices/replace', {
      method: 'POST',
      body: JSON.stringify({ targetDeviceId }),
    }, true),
};

export interface MusicTaste {
  onboardingStatus: 'NEW' | 'COMPLETE' | 'SKIPPED';
  languages: string[]; genres: string[]; favoriteArtistIds: string[]; customArtists: string[]; useActivity: boolean;
}
export interface RecommendationArtist { id: string; name: string; languages: string[]; genres: string[] }
export interface RecommendationCatalog { languages: string[]; genres: string[]; artists: RecommendationArtist[] }
export interface RecommendationPick extends RecommendationArtist { query: string; reason: string; score: number }
export interface RecommendationFeed { modelVersion: string; profile: MusicTaste; sections: { id: string; title: string; picks: RecommendationPick[] }[] }
export const recommendationApi = {
  catalog: () => request<RecommendationCatalog>('/recommendations/catalog', {}, true),
  feed: () => request<RecommendationFeed>('/recommendations/feed', {}, true),
  save: (profile: MusicTaste) => request<MusicTaste>('/recommendations/profile', { method: 'PUT', body: JSON.stringify(profile) }, true),
  reset: () => request<{ ok: boolean }>('/recommendations/profile', { method: 'DELETE' }, true),
  event: (event: { artistId: string; kind: 'LIKE' | 'DISLIKE' | 'OPEN'; eventId: string }) => request<{ ok: boolean }>('/recommendations/events', { method: 'POST', body: JSON.stringify(event) }, true),
};

export const historyApi = {
  logSearch: (userId: string, query: string) =>
    request<{ success: boolean; entry: any }>('/history/search', {
      method: 'POST',
      body: JSON.stringify({ userId, query }),
    }, true),
  
  logListen: (userId: string, data: { youtubeId: string; title: string; artist?: string; thumbnail?: string }) =>
    request<{ success: boolean; entry: any }>('/history/listen', {
      method: 'POST',
      body: JSON.stringify({ userId, ...data }),
    }, true),

  getRecent: (userId: string) =>
    request<{ listens: any[]; searches: any[] }>(`/history/recent?userId=${encodeURIComponent(userId)}`, {}, true),
};


export interface AccountPlaylistTrack {
  id: string;
  title: string;
  artist?: string | null;
  youtubeId?: string | null;
  thumbnail?: string | null;
}

export interface AccountPlaylist {
  id: string;
  name: string;
  tracks: AccountPlaylistTrack[];
}

export interface AccountCatalogSong {
  id: string; title: string; artist: string; album?: string | null; artwork?: string | null;
  thumbnail?: string | null; duration?: number | null; youtubeID?: string | null; source: string; sourceSongID?: string | null;
}
export interface AccountCatalogPage { songs: AccountCatalogSong[]; nextCursor: string | null; total: number }

export const accountLibraryApi = {
  getPlaylists: () => request<{ playlists: AccountPlaylist[] }>('/api/playlists', {}, true),
  getSongs: (query = '', cursor: string | null = null) => {
    const params = new URLSearchParams({ view: 'songs', limit: '60', q: query });
    if (cursor) params.set('cursor', cursor);
    return request<AccountCatalogPage>(`/api/playlists/catalog?${params}`, {}, true);
  },
  resolveSong: (song: AccountCatalogSong) => request<{ youtubeId: string; thumbnail?: string }>('/api/bridge/resolve', {
    method: 'POST', body: JSON.stringify({ title: song.title, artist: song.artist, songId: song.sourceSongID || undefined }),
  }, true),
};
