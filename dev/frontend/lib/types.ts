// lib/types.ts — Shared frontend types (mirrors backend src/types/index.ts)

export interface JoinRequest {
  socketId: string;
  displayName: string;
  timestamp?: number;
  isNudge?: boolean;
  userId?: string;
}

export interface TrackActivity {
  id: string;
  roomId: string;
  title: string;
  progress: number;
  status: 'active' | 'complete' | 'failed' | 'cancelled';
  indeterminate?: boolean;
  trackUrl?: string;
  socketId?: string;
  error?: string;
}


export enum PlaybackState {
  IDLE    = 'IDLE',
  PLAYING = 'PLAYING',
  PAUSED  = 'PAUSED',
  SEEKING = 'SEEKING',
}

export interface Participant {
  socketId:    string;
  displayName: string;
  joinedAt:    number;
  isReady:     boolean;
  volume:      number;
  isBlocked?:  boolean;
  isMuted?:    boolean;
  userId?:     string;
  deviceId?:   string;
  deviceName?: string;
  outputDeviceName?: string;
  outputDeviceType?: string;
  /** Median RTT to server in ms — updated after each NTP burst */
  latency?:    number;
  /** IQR-based jitter in ms — updated after each NTP burst */
  jitter?:     number;
}

export interface TrackQueueItem {
  id:         string;
  trackUrl:   string;
  title:      string;
  artist?:    string;
  fileName:   string;
  queueIndex: number;
  isCurrent:  boolean;
  /** Set once the track played through to the end; drives the History section. */
  playedAt?:  number;
  addedBy:    string;
  addedByName?: string;
  thumbnail?: string;
  metadataSource?: 'library';
  coverUrl?:  string;
  createdAt:  number;
  sizeBytes?: number; // used for smart prefetch timing
  durationSec?: number;
}

export interface DeviceSpatialState {
  deviceId: string;
  position: { angle: number; radius: number; elevation: number; };
}

export interface RoomSnapshot {
  roomId:                 string;
  roomInstanceId?:        string;
  playbackInstanceId?:    string | null;
  queueVersion?:          number;
  nextTrack?:             TrackQueueItem | null;
  trackUrl:               string | null;
  position:               number;      // ms at the time of snapshot
  state:                  PlaybackState;
  hostId:                 string | null;
  timestamp:              number;      // server epoch when snapshot was taken
  createdAt?:             number | string; // server epoch when room session started
  sessionDurationMs?:     number;
  accumulatedSessionTime?: number;
  participants:           Participant[];
  queue:                  TrackQueueItem[];
  spatial:                DeviceSpatialState[];
  startEpoch?:            number | null;
  pauseOffset?:           number;
  isPlaying?:             boolean;
  pendingPlay?:           boolean;
  isPrivate?:             boolean;
  shuffle:                boolean;
  repeatMode:             "off" | "track" | "all";
  autoplay?:              boolean;
}

export interface PlaybackSchedulePayload {
  roomId?: string;
  roomInstanceId?: string;
  playbackInstanceId?: string | null;
  atEpoch: number;
  startEpoch: number;
  fromPosition: number;
  trackUrl?: string;
  title?: string;
  artist?: string;
}

export interface PlaybackPausePayload {
  roomId?: string;
  roomInstanceId?: string;
  pauseOffset: number;
}

export interface PingPayload  { t0: number; seq?: number; }
export interface PongPayload  { t0: number; t1: number; t2: number; seq?: number; }
