// ─── Shared type definitions ───────────────────────────────────────────────

import { PlaybackState } from '../core/PlaybackState';

export interface AudioOutput {
  id?: string;
  name: string;
  type: 'builtIn' | 'bluetooth' | 'wired' | 'airPlay' | 'other';
  selected: boolean;
  volume?: number;
}

export interface Participant {
  socketId:    string;
  displayName: string;
  joinedAt:    number; // epoch ms
  isReady:     boolean;
  volume:      number;
  isBlocked?:  boolean;
  isMuted?:    boolean;
  userId?:     string;
  deviceId?:   string;
  deviceName?: string;
  outputDeviceName?: string;
  outputDeviceType?: string;
  audioOutputs?: AudioOutput[];
  latency?:    number;
  jitter?:     number;
}


export type RepeatMode = 'off' | 'all' | 'track';

/** What an enqueue route hands to the queue. Metadata is resolved before this point. */
export interface QueueTrackInput {
  trackUrl:     string;
  title?:       string;
  artist?:      string;
  thumbnail?:   string;
  fileName?:    string;
  durationSec?: number;
  metadataSource?: 'library';
}

export interface QueueItem {
  id:           string;
  /** Normalized track identity — the dedup key. See trackKey() in core/RoomQueue.ts. */
  key:          string;
  trackUrl:     string;
  title:        string;
  artist:       string;
  thumbnail?:   string;
  fileName:     string;
  addedBy:      string;
  createdAt:    number;
  /** Stamped when the pointer *leaves* this track. Drives the History section — tracks the
   *  pointer skips over are never stamped, so jumping ahead doesn't fake a listen. */
  playedAt?:    number;
  durationSec?: number;
  metadataSource?: 'library';
}

/** Queue item as broadcast to clients — position and current flag are derived, never stored. */
export interface TrackQueueItem extends QueueItem {
  queueIndex: number;
  isCurrent:  boolean;
}

export interface RoomSnapshot {
  roomId:                 string;
  roomInstanceId?:        string;
  playbackInstanceId?:    string | null;
  trackUrl:               string | null;
  position:               number;       // ms, computed at snapshot time
  state:                  PlaybackState;
  hostId:                 string | null;
  timestamp:              number;       // server epoch when snapshot was taken
  createdAt?:             number;       // server epoch when room session started
  sessionDurationMs?:     number;       // active session duration in ms
  accumulatedSessionTime?: number;      // active session duration in seconds
  participants:           Participant[];
  spatial:                DeviceSpatialState[];
  startEpoch?:            number | null;
  pauseOffset?:           number;
  isPlaying?:             boolean;
  pendingPlay?:           boolean;
  isPrivate?:             boolean;
  queue:                  TrackQueueItem[];
  queueVersion:           number;
  nextTrack?:             TrackQueueItem | null;
  shuffle:                boolean;
  repeatMode:             RepeatMode;
  autoplay:               boolean;
}

export interface SpatialPosition {
  angle: number;
  radius: number;
  elevation: number;
}

export interface DeviceSpatialState {
  deviceId: string;
  position: SpatialPosition;
}

export interface JoinPayload  { roomId: string; displayName: string; userId?: string; deviceId?: string; deviceName?: string; deviceType?: string; isReady?: boolean; }
export interface LeavePayload { roomId: string; }
export interface SeekPayload  { roomId: string; position: number; }
export interface SetParticipantVolumePayload { roomId: string; targetSocketId?: string; volume: number; }
export interface TrackPayload { roomId: string; trackUrl: string; }
export interface PingPayload  { t0: number; seq?: number; }
export interface PongPayload  { t0: number; t1: number; t2: number; seq?: number; }

export interface PlaybackSchedulePayload {
  roomId?: string;
  roomInstanceId?: string;
  playbackInstanceId?: string | null;
  startEpoch: number;
  fromPosition: number;
  trackUrl?: string;
  atEpoch: number;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  socketId: string;
  userId?: string;
  displayName: string;
  message: string;
  timestamp: number;
}
