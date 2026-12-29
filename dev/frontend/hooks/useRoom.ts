"use client";

import { browserDeviceAnnouncement, currentBrowserDevice } from "../lib/browserDevice";

import { useEffect, useRef, useCallback, useState } from 'react';
import { useAdaptiveSync, NetworkQuality } from './useAdaptiveSync';
import { useSyncController } from './useSyncController';
import { startPlaybackSyncLoop } from '../lib/playbackSyncLoop';
import { useSyncTelemetry } from './useSyncTelemetry';
import { getSocket } from '../lib/socket';
import { roomJoinRetry } from '../lib/roomJoinRetry';
import { roomsApi, historyApi, recommendationApi, RoomDetailsResponse, getDeviceId } from '../lib/api';
import { RoomSnapshot, PlaybackState, Participant, TrackQueueItem, DeviceSpatialState, PlaybackSchedulePayload, PlaybackPausePayload, type TrackActivity } from '../lib/types';
import { useAudio } from '../context/AudioContext';
import { useTrackPrefetcher, type PrefetchState } from './useTrackPrefetcher';
import { getYoutubeTrackTitle } from '../lib/colorExtractor';
import { ytId } from '../lib/youtube';

import { isSameTrack } from '../lib/trackIdentity';
import { applyQueueUpdate, normalizeRoomSnapshot, type QueueUpdate } from '../lib/roomState';
import { resolvePlayableTrack } from '../lib/trackDownload';
import { updateTransferActivities, visibleTransferActivity } from '../lib/transferActivity';
import { estimateClockSample, selectClockOffset, probeClock } from '../lib/syncClock';

interface UseRoomOptions {
  roomId:      string;
  displayName: string;
  userId?:     string;
  authLoading?: boolean;
  connectionAttempt?: number;
}

interface UseRoomReturn {
  snapshot:     RoomSnapshot | null;
  participants: Participant[];
  isConnected:  boolean;
  joinStatus:   'joined' | 'pending' | 'denied' | 'connecting' | 'not_found';
  /** Server-sent failure, already written for a person. Clears itself. */
  lastError:    string | null;
  dismissError: () => void;
  /** Why the join was refused, when the server said. */
  notFoundReason: string | null;
  pendingRequests: { socketId: string, displayName: string, isNudge?: boolean, userId?: string }[];
  currentSocketId: string | null;
  clockOffset:  number;

  allReady:     boolean;      
  play:         () => void;
  pause:        () => void;
  seek:         (positionMs: number) => void;
  nextTrack:    () => void;
  prevTrack:    () => void;
  setReady:     (isReady: boolean) => void;
  setParticipantVolume: (targetSocketId: string, volume: number) => void;
  leave:        () => void;
  incomingTrack: TrackActivity | null;
  deviceSyncProgress: Record<string, number>;
  togglePrivate: (isPrivate: boolean) => void;
  approveJoin:  (targetSocketId: string, displayName: string) => void;
  denyJoin:     (targetSocketId: string) => void;
  notifyHost:   () => void;
  resetRoom:    () => void;
  removeFromQueue: (itemId: string) => void;
  jumpToTrack: (trackId: string) => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  toggleAutoplay: () => void;
  playOnThisDevice: boolean;
  setPlayOnThisDevice: (enabled: boolean) => void;
  localOnlyMode: boolean;
  setLocalOnlyMode: (enabled: boolean) => void;
  enqueueLocalTrack: (track: { trackUrl: string; title: string; artist?: string; thumbnail?: string; metadataSource?: 'library' }, playNow: boolean) => void;
  reorderLocalQueue: (itemId: string, newIndex: number) => void;
  clearLocalQueue: () => void;
  syncInFlightRef: React.MutableRefObject<boolean>;
  hasClockSync: React.MutableRefObject<boolean>;
  /** Current network quality tier for this device — updates reactively */
  networkQuality: NetworkQuality;
  /** Smart next-track prefetch state */
  prefetch: PrefetchState;
  /** True only during a reconnect when we already have a snapshot — use for a subtle banner, not a full-screen loader */
  isReconnecting: boolean;
}

// NTP / drift parameters are now dynamically adjusted per-device by useAdaptiveSync.
// See hooks/useAdaptiveSync.ts for the tier table and EWMA blending logic.

export function useRoom({ roomId, displayName, userId, authLoading = false, connectionAttempt = 0 }: UseRoomOptions): UseRoomReturn {
  // ── Adaptive network-quality engine ──────────────────────────────────────
  // paramsRef holds the adaptive NTP/drift settings and updates after every burst.
  // networkQuality is a reactive string tier for UI display.

  const socket = getSocket();
  const { paramsRef, networkQuality, reportBurst } = useAdaptiveSync(socket);
  const audio  = useAudio();

  // ── SyncController — single authority for playback + drift correction ──
  const syncRef = useSyncController();
  const sync = syncRef.current;

  const [snapshot,     setSnapshotState]     = useState<RoomSnapshot | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [isConnected,  setIsConnected]  = useState(() => socket.connected);
  const [joinStatus,   setJoinStatus]   = useState<'joined' | 'pending' | 'denied' | 'connecting' | 'not_found'>('connecting');
  const [lastError,    setLastError]    = useState<string | null>(null);
  const [notFoundReason, setNotFoundReason] = useState<string | null>(null);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [playOnThisDevice, setPlayOnThisDeviceState] = useState(true);
  const playOnThisDeviceRef = useRef(true);
  const [localOnlyMode, setLocalOnlyModeState] = useState(false);
  const localOnlyModeRef = useRef(false);
  const localPrefetchingAutoplayRef = useRef(false);
  const localRecentAutoplayRef = useRef<string[]>([]);
  const localQueueCounterRef = useRef(0);
  const [pendingRequests, setPendingRequests] = useState<{ socketId: string, displayName: string, isNudge?: boolean, userId?: string }[]>([]);
  const [currentSocketId, setCurrentSocketId] = useState<string | null>(() => socket.id ?? null);
  const [clockOffset,  setClockOffset]  = useState(0);
  const allReady = participants.length > 0 && participants.every(p => p.isReady || p.isBlocked);
  const [incomingTrack, setIncomingTrack] = useState<TrackActivity | null>(null);
  const incomingActivities = useRef(new Map<string, TrackActivity>());
  const publishIncoming = useCallback((activity: TrackActivity) => {
    incomingActivities.current = updateTransferActivities(incomingActivities.current, activity);
    setIncomingTrack(visibleTransferActivity(incomingActivities.current));
  }, []);
  const clearIncoming = useCallback(() => {
    incomingActivities.current.clear();
    setIncomingTrack(null);
  }, []);
  const [deviceSyncProgress, setDeviceSyncProgress] = useState<Record<string, number>>({}); 

  const audioRef = useRef(audio);
  useEffect(() => { audioRef.current = audio; }, [audio]);

  const snapshotRef = useRef<RoomSnapshot | null>(null);
  const clockOffsetRef = useRef(clockOffset);

  const connectionGenerationRef = useRef(0);
  const joinedRef = useRef(false);
  const receivedSnapshotRef = useRef(false);
  const ntpPromiseRef = useRef<Promise<void> | null>(null);
  const lazyLoadRef = useRef<{ key: string; controller: AbortController } | null>(null);
  const pauseOnRejoinRef = useRef(false);
  const lastCompletionRef = useRef<{ trackUrl: string; playbackInstanceId?: string | null } | null>(null);
  const setSnapshot = useCallback((update: React.SetStateAction<RoomSnapshot | null>) => {
    const next = typeof update === 'function' ? update(snapshotRef.current) : update;
    snapshotRef.current = next;
    setSnapshotState(next);
  }, []);
  useEffect(() => { clockOffsetRef.current = clockOffset; }, [clockOffset]);

  // Bind SyncController to the audio system + refs (runs once)
  const lastBurstRttsRef = useRef<number[]>([]);

  useEffect(() => {
    sync.bind(audioRef, clockOffsetRef, paramsRef, hasClockSync);
    sync.updateRoom({ roomId });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bind once
  }, []);

  // ── ML telemetry — silent, best-effort, runs on idle callbacks ────────────
  useSyncTelemetry({
    syncRef,
    clockOffsetRef,
    snapshot,
    networkQuality,
    roomId,
    userId,
    sessionId: currentSocketId ?? 'unknown',
    lastBurstRttsRef,
  });

  const syncInFlightRef = useRef(false);
  const hasClockSync = useRef(false);
  const reportedBlockedRef = useRef<boolean | null>(null);

  const setReady = useCallback((isReady: boolean) => {
    const snap = snapshotRef.current;
    if (!socket.connected || !joinedRef.current || !snap?.trackUrl) return;
    socket.emit('room:clientReady', {
      roomId, trackUrl: snap.trackUrl,
      isReady: isReady && audioRef.current.isReadyForTrack(snap.trackUrl),
    });
  }, [socket, roomId]);

  const getTrackTitle = useCallback((trackUrl: string | null | undefined, queue: TrackQueueItem[] = []) => {
    if (trackUrl) {
      const playingId = ytId(trackUrl);
      const match = queue.find((item) => {
        if (item.trackUrl === trackUrl) return true;
        const itemId = ytId(item.trackUrl);
        return playingId !== null && itemId !== null && playingId === itemId;
      });

      if (match?.title && !match.title.startsWith('youtube:') && match.title !== 'Track') {
        return match.title;
      }

      if (playingId) {
        const fetchedTitle = getYoutubeTrackTitle(playingId);
        if (fetchedTitle) return fetchedTitle;
        return playingId;
      }
    }

    const currentQueueItem = queue.find((item) => item.isCurrent);
    if (currentQueueItem?.title && !currentQueueItem.title.startsWith('youtube:') && currentQueueItem.title !== 'Track') {
      return currentQueueItem.title;
    }

    if (!trackUrl) return "Unknown Track";
    const clean = trackUrl.replace(/^(?:youtube:|ws-p2p:yt:)/, '');
    const fileName = clean.split('/').pop() ?? '';
    const rawId = fileName.split('?')[0].replace(/\.[^.]+$/, '');
    const id = ytId(rawId);
    if (id) {
      const fetchedTitle = getYoutubeTrackTitle(id);
      if (fetchedTitle) return fetchedTitle;
      return id;
    }
    const formatted = rawId.replace(/^\d+_/, '').replace(/_/g, ' ');
    if (formatted && !formatted.startsWith('youtube:')) return formatted;
    return "SyncBeats Track";
  }, []);

  const loadAndSetTrack = useCallback((trackUrl: string | null | undefined, title: string, artist = '') => {
    // A completed or failed lazy lookup belongs only to its original selection.
    for (const [id, entry] of incomingActivities.current) {
      if (id.startsWith('resolve:') && entry.trackUrl !== trackUrl) {
        incomingActivities.current.delete(id);
        setIncomingTrack(visibleTransferActivity(incomingActivities.current));
      }
    }
    if (!trackUrl) {
      if (lazyLoadRef.current) incomingActivities.current.delete('resolve:' + lazyLoadRef.current.key);
      lazyLoadRef.current?.controller.abort();
      lazyLoadRef.current = null;
      setIncomingTrack(visibleTransferActivity(incomingActivities.current));
      audioRef.current.clearTrack();
      return;
    }
    if (trackUrl.startsWith('spotify-lazy:')) {
      const item = snapshotRef.current?.queue.find(track => track.trackUrl === trackUrl);
      if (!item || lazyLoadRef.current?.key === item.id) return;
      lazyLoadRef.current?.controller.abort();
      const controller = new AbortController();
      lazyLoadRef.current = { key: item.id, controller };
      audioRef.current.clearTrack();
      const operation: TrackActivity = { id: 'resolve:' + item.id, roomId, title, trackUrl, status: 'active', progress: 0, indeterminate: true };
      publishIncoming(operation);
      void resolvePlayableTrack(item, roomId, controller.signal).then(() => {
        if (!controller.signal.aborted) publishIncoming({ ...operation, status: 'complete', progress: 100 });
        if (!controller.signal.aborted && socket.connected && joinedRef.current) socket.emit('room:resync', { roomId });
      }).catch(error => {
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : 'Could not prepare this track';
          publishIncoming({ ...operation, status: 'failed', error: message });

        }
      }).finally(() => {
        if (lazyLoadRef.current?.controller === controller) {
          lazyLoadRef.current = null;
        }
      });
      return;
    }
    if (lazyLoadRef.current) {
      lazyLoadRef.current.controller.abort();
      incomingActivities.current.delete('resolve:' + lazyLoadRef.current.key);
      lazyLoadRef.current = null;
      setIncomingTrack(visibleTransferActivity(incomingActivities.current));
    }
    audioRef.current.setTrack(trackUrl, title, artist);
  }, [roomId, socket, publishIncoming]);

  const applyRoomDetails = useCallback((details: RoomDetailsResponse) => {
    if (localOnlyModeRef.current) return;
    let snap: RoomSnapshot | null = null;
    let parts: Participant[] = [];

    if (details.live) {
      const parsedLiveCreated = details.live.createdAt ? (typeof details.live.createdAt === 'number' ? details.live.createdAt : new Date(details.live.createdAt).getTime()) : undefined;
      const liveCreatedMs = parsedLiveCreated ?? (details.db?.created_at ? new Date(details.db.created_at).getTime() : undefined);
      const fallbackDurationMs = typeof liveCreatedMs === 'number' ? Math.max(0, Date.now() - liveCreatedMs) : undefined;
      const durationMs = details.live.sessionDurationMs ?? fallbackDurationMs;

      snap = {
        roomId:       details.live.roomId,
        trackUrl:     details.live.trackUrl,
        position:     details.live.position,
        state:        details.live.state as PlaybackState,
        startEpoch:   details.live.startEpoch ?? null,
        pauseOffset:  details.live.pauseOffset ?? 0,
        isPlaying:    details.live.isPlaying ?? (details.live.startEpoch != null && details.live.state === 'PLAYING'),
        pendingPlay:  details.live.pendingPlay ?? false,
        hostId:       details.live.hostId,
        timestamp:    details.live.timestamp,
        createdAt:    liveCreatedMs,
        sessionDurationMs: durationMs,
        accumulatedSessionTime: details.live.accumulatedSessionTime ?? (durationMs ? Math.floor(durationMs / 1000) : undefined),
        participants: details.live.participants as Participant[],
        queue:        details.live.queue as TrackQueueItem[],
        spatial:      (details.live.spatial as DeviceSpatialState[]) || [],
        isPrivate:    details.live.isPrivate,
        shuffle:      details.live.shuffle ?? false,
        repeatMode:   details.live.repeatMode ?? 'off',
      };
      parts = details.live.participants as Participant[];
    } else if (details.db) {
      const dbCreatedMs = details.db.created_at ? new Date(details.db.created_at).getTime() : Date.now();
      const durationMs = Math.max(0, Date.now() - dbCreatedMs);
      snap = {
        roomId,
        trackUrl:     details.db.track_url,
        position:     details.db.position_ms,
        state:        PlaybackState.PAUSED,
        startEpoch:   null,
        pauseOffset:  Math.max(0, details.db.position_ms / 1000),
        isPlaying:    false,
        pendingPlay:  false,
        hostId:       details.db.host_id,
        timestamp:    Date.now(),
        createdAt:    dbCreatedMs,
        sessionDurationMs: durationMs,
        accumulatedSessionTime: Math.floor(durationMs / 1000),
        participants: details.participants.map(p => ({ ...p, isReady: false })),
        queue:        details.queue as TrackQueueItem[],
        spatial:      [],
        isPrivate:    details.db.is_private,
        shuffle:      details.db.shuffle ?? false,
        repeatMode:   (details.db.repeat_mode as "off" | "track" | "all") ?? 'off',
      };
      parts = details.participants.map(p => ({ ...p, isReady: false }));
    }

    if (snap) {
      setSnapshot(snap);
      setParticipants(parts);
      const currentParticipant = parts.find(p => p.socketId === socket.id);
      if (currentParticipant) audioRef.current.setVolume(currentParticipant.volume);

      if (snap.trackUrl) {
        loadAndSetTrack(snap.trackUrl, getTrackTitle(snap.trackUrl, snap.queue));
      }
    }
  }, [roomId, socket, getTrackTitle, loadAndSetTrack, setSnapshot]);

  const runNtpBurst = useCallback((): Promise<void> => {
    if (!socket.connected) return Promise.resolve();
    if (ntpPromiseRef.current) return ntpPromiseRef.current;
    const generation = connectionGenerationRef.current;
    syncInFlightRef.current = true;
    const work = (async () => {

    // Read adaptive params snapshot for this burst
    const p = paramsRef.current; // paramsRef is a stable ref — no dep needed
    const offsetSamples: { offsetMs: number; rttMs: number }[] = [];
    const rttSamples:    number[] = []; // ALL rtts (including rejected) for quality classification

    for (let i = 0; i < p.NTP_SAMPLE_COUNT; i++) {
      if (generation !== connectionGenerationRef.current || !socket.connected) return;
      const { t0, t1, t2, t3, elapsedMs } = await probeClock(socket, 1000);
      if (generation !== connectionGenerationRef.current || !socket.connected) return;
      const sample = estimateClockSample({ t0, t1, t2, t3 });
      const validServerSample = Number.isFinite(t1) && Number.isFinite(t2) && Number.isFinite(sample.rttMs) && sample.rttMs >= 0;
      const rtt = validServerSample ? sample.rttMs : elapsedMs;
      rttSamples.push(rtt); // always collect, even noisy ones
      if (validServerSample) {
        offsetSamples.push(sample);
      }
      if (i + 1 < p.NTP_SAMPLE_COUNT) await new Promise(r => setTimeout(r, p.NTP_PING_GAP_MS));
    }

    if (generation !== connectionGenerationRef.current || !socket.connected) return;
    const median = selectClockOffset(offsetSamples, p.NTP_RTT_GATE_MS, !hasClockSync.current);
    if (median !== null) {
      // EWMA blend to smooth network jitter. If we already have a sync, 
      // blend the new measurement (20% new, 80% old) unless it's a massive shift (>100ms).
      if (hasClockSync.current) {
        const diff = Math.abs(median - clockOffsetRef.current);
        const alpha = diff > 100 ? 0.8 : 0.2; 
        const blended = clockOffsetRef.current * (1 - alpha) + median * alpha;
        clockOffsetRef.current = blended;
        setClockOffset(blended);
      } else {
        clockOffsetRef.current = median;
        setClockOffset(median);
        hasClockSync.current = true;
      }
    }

    // Feed raw RTTs into the adaptive engine — updates params and reports stats to server
    reportBurst(rttSamples, roomId);
    // Also store them for ML telemetry batching
    lastBurstRttsRef.current = rttSamples.slice();

    sync.resetClockBaseline();
    // A playing client can regain clock trust without a new play command.
    if (audioRef.current.isPlaying) sync.correctDrift();
    })().finally(() => {
      if (ntpPromiseRef.current === work) {
        ntpPromiseRef.current = null;
        syncInFlightRef.current = false;
      }
    });
    ntpPromiseRef.current = work;
    return work;
  }, [reportBurst, roomId, socket, sync]); // paramsRef is a stable ref, not listed

  // NTP resync — self-scheduling so the interval dynamically follows paramsRef.
  // Each burst schedules the next one after it finishes, reading the current
  // adaptive resync delay at that point in time.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      if (timer !== undefined) window.clearTimeout(timer);
      // Read delay fresh from adaptive params at scheduling time
      timer = window.setTimeout(async () => {
        timer = undefined;
        if (!cancelled) {
          if (document.visibilityState === 'visible' || audioRef.current.isPlaying) await runNtpBurst();
          scheduleNext();
        }
      }, Math.max(document.visibilityState === 'visible' ? 0 : 15_000, paramsRef.current.NTP_RESYNC_INTERVAL_MS));
    };

    const handleVisibility = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (document.visibilityState !== 'visible') {
        scheduleNext();
        return;
      }
      if (joinedRef.current && socket.connected) {
        void runNtpBurst().finally(scheduleNext);
      } else {
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [runNtpBurst, socket]); // paramsRef is a stable ref, safe to omit

  // ── Drift correction — now fully delegated to SyncController ──────────────
  // Keep pitch fixed at 1.0; use a short crossfade for larger drift. A low-rate
  // timer avoids waking mobile browsers 20 times per second for tiny errors.
  useEffect(() => {
    return startPlaybackSyncLoop({
      correctDrift: () => { if (!localOnlyModeRef.current) sync.correctDrift(); },
      isPlaying: () => audioRef.current.isPlaying,
      getIntervalMs: () => paramsRef.current.DRIFT_CHECK_INTERVAL_MS,
    });
  }, [sync, paramsRef]);

  useEffect(() => {
    const report = () => {
      if (!socket.connected || !joinedRef.current || sync.getIntent().state !== 'playing') return;
      socket.emit('sync:diagnostic', { roomId, ...sync.getDiagnostics(),
        tabVisible: document.visibilityState === 'visible', deviceType: currentBrowserDevice().type });
    };
    const timer = window.setInterval(report, 10_000);
    return () => window.clearInterval(timer);
  }, [roomId, socket, sync]);

  useEffect(() => {
    receivedSnapshotRef.current = false;
    joinedRef.current = false;
    hasClockSync.current = false;
    setSnapshot(null);
    clearIncoming();
    setDeviceSyncProgress({});
    lastCompletionRef.current = null;
    sync.updateRoom({ roomId });
    return () => {
      connectionGenerationRef.current++;
      joinedRef.current = false;
      lazyLoadRef.current?.controller.abort();
      lazyLoadRef.current = null;
      sync.idle();
      audioRef.current.clearTrack();
    };
  }, [roomId, setSnapshot, sync, clearIncoming]);

  useEffect(() => {
    let cancelled = false;
    let stopJoinRetries: (() => void) | undefined;

    const handleConnect = () => {
      if (localOnlyModeRef.current) return;
      connectionGenerationRef.current++;
      ntpPromiseRef.current = null;
      joinedRef.current = false;
      hasClockSync.current = false;
      setIsConnected(true);
      setCurrentSocketId(socket.id ?? null);
      // If we already have a snapshot (we've been in this room before), this is a
      // RECONNECT not a first join. Keep joinStatus as-is and use isReconnecting
      // so the room UI stays visible with only a subtle banner shown.
      if (snapshotRef.current) {
        setIsReconnecting(true);
      } else {
        setJoinStatus('connecting');
      }
      stopJoinRetries?.();
      if (authLoading) return;
      stopJoinRetries = roomJoinRetry(() => {
        if (!cancelled && socket.connected && !joinedRef.current) {
          socket.emit('room:join', {
            roomId, displayName, userId, deviceId: getDeviceId(), deviceType: currentBrowserDevice().type, isReady: false,
          });
        }
      });
      runNtpBurst();
    };

    const handleDisconnect = () => {
      stopJoinRetries?.();
      if (localOnlyModeRef.current) return;
      connectionGenerationRef.current++;
      ntpPromiseRef.current = null;
      joinedRef.current = false;
      hasClockSync.current = false;
      setIsConnected(false);
      setIsReconnecting(!!snapshotRef.current);
      audioRef.current.cancelPendingStart();
      // Cached audio can continue; shared commands are gated until the room is rejoined.
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);

    const applySnapshot = (snap: RoomSnapshot, isJoin = false) => {
      if (cancelled || localOnlyModeRef.current || snap.roomId !== roomId) return;
      const previous = snapshotRef.current;
      if (!isJoin && !joinedRef.current) return;
      if (!isJoin && previous?.roomInstanceId && snap.roomInstanceId && previous.roomInstanceId !== snap.roomInstanceId) return;
      if (!isJoin && previous?.queueVersion != null && snap.queueVersion != null && snap.queueVersion < previous.queueVersion) return;
      const trackChanged = !isSameTrack(previous?.trackUrl, snap.trackUrl);
      if (isJoin) {
        receivedSnapshotRef.current = true;
        joinedRef.current = true;
        setJoinStatus('joined');
        setIsReconnecting(false);
      }
      setSnapshot(snap);
      setParticipants(snap.participants);
      const completion = lastCompletionRef.current;
      if (completion && (!isSameTrack(completion.trackUrl, snap.trackUrl) || completion.playbackInstanceId !== snap.playbackInstanceId || !snap.isPlaying)) {
        lastCompletionRef.current = null;
      } else if (isJoin && completion?.playbackInstanceId && !pauseOnRejoinRef.current) {
        // A cached source may finish during transport loss. Report it only after
        // the server confirms that this exact instance is still current.
        socket.emit('playback:ended', { roomId, ...completion });
      }
      setDeviceSyncProgress(progress => trackChanged ? {} : Object.fromEntries(
        snap.participants.filter(p => p.socketId in progress).map(p => [p.socketId, p.isReady || p.isBlocked ? 100 : progress[p.socketId]])
      ));
      const item = snap.queue.find(track => track.isCurrent || isSameTrack(track.trackUrl, snap.trackUrl));
      loadAndSetTrack(snap.trackUrl, item?.title || getTrackTitle(snap.trackUrl, snap.queue), item?.artist || '');
      const before = sync.getGen();
      if (pauseOnRejoinRef.current && snap.isPlaying) {
        sync.pause(audioRef.current.getTruePosition());
        if (isJoin) socket.emit('playback:pause', { roomId });
      } else {
        pauseOnRejoinRef.current = false;
        sync.reconcile(snap);
      }
      const myParticipant = snap.participants.find(p => p.socketId === socket.id);
      if (!playOnThisDeviceRef.current) {
        if (isJoin || !myParticipant?.isMuted) {
          reportedBlockedRef.current = true;
          socket.emit('playback:blocked', { roomId, blocked: true, muted: true });
        }
      } else if (snap.trackUrl && !myParticipant?.isReady && audioRef.current.isReadyForTrack(snap.trackUrl)) {
        setReady(true);
      }
      if (snap.isPlaying && snap.startEpoch != null && !pauseOnRejoinRef.current && (isJoin || before !== sync.getGen())) {
        const gen = sync.getGen();
        const connection = connectionGenerationRef.current;
        const applyCurrentSchedule = () => {
          if (cancelled || !joinedRef.current || !hasClockSync.current || connection !== connectionGenerationRef.current) return;
          sync.applyScheduleIfCurrent(gen, {
            roomId, roomInstanceId: snap.roomInstanceId,
            playbackInstanceId: snap.playbackInstanceId,
            startEpoch: snap.startEpoch!, fromPosition: snap.pauseOffset ?? 0,
            atEpoch: snap.startEpoch! + (snap.pauseOffset ?? 0) * 1000,
            trackUrl: snap.trackUrl || undefined,
          }, clockOffsetRef.current);
        };
        if (hasClockSync.current) {
          // Do not make a live playback event wait behind a new ping burst.
          // The existing offset is enough to schedule against the epoch; a
          // background burst then refines it and drift recovery corrects error.
          applyCurrentSchedule();
          void runNtpBurst().then(() => sync.correctDrift());
        } else {
          // On first join there is no measured offset yet, so wait for the
          // first burst before translating server epoch to the local clock.
          void runNtpBurst().then(applyCurrentSchedule);
        }
      }
      if (!isJoin && trackChanged && snap.trackUrl && previous?.isPlaying && userId) {
        historyApi.logListen(userId, {
          youtubeId: ytId(snap.trackUrl) || snap.trackUrl,
          title: item?.title || getTrackTitle(snap.trackUrl, snap.queue),
          artist: item?.artist || '', thumbnail: item?.thumbnail || item?.coverUrl || '',
        }).catch(() => {});
      }
    };

    const handleSnapshot = (raw: unknown) => {
      const snap = normalizeRoomSnapshot(raw, roomId);
      if (!snap) return;
      stopJoinRetries?.();
      const firstJoin = !receivedSnapshotRef.current;
      applySnapshot(snap, true);
      const browserDevice = currentBrowserDevice();
      const ownDevice = snap.participants.find(p => p.socketId === socket.id);
      const announcement = browserDeviceAnnouncement(browserDevice, ownDevice);
      if (ownDevice && announcement) socket.emit('room:updateDevice', { roomId, ...announcement });
      if (firstJoin) window.dispatchEvent(new CustomEvent('syncbeats:welcome-burst'));
    };
    const handleStateChanged = (raw: unknown) => {
      const snap = normalizeRoomSnapshot(raw, roomId);
      if (snap) applySnapshot(snap);
    };
    socket.on('room:snapshot', handleSnapshot);
    socket.on('room:stateChanged', handleStateChanged);

    const refreshOnReturn = () => {
      if (localOnlyModeRef.current || document.visibilityState !== 'visible') return;
      sync.resetClockBaseline();
      if (!socket.connected) { socket.connect(); return; }
      if (joinedRef.current) {
        hasClockSync.current = false;
        socket.emit('room:resync', { roomId });
        void runNtpBurst().then(() => sync.correctDrift());
      }
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('pageshow', refreshOnReturn);
    window.addEventListener('online', refreshOnReturn);

    const handleParticipantJoined = (p: Participant) => {
      setParticipants(prev => {
        if (prev.find(x => x.socketId === p.socketId)) return prev;
        return [...prev, p];
      });

      // Notify room members via room-activity event (no emojis / no toast popup)
      if (p.socketId !== socket.id) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("syncbeats:room-activity", {
            detail: { type: "join", displayName: p.displayName }
          }));
          window.dispatchEvent(new CustomEvent("syncbeats:welcome-burst"));
        }
      }
    };
    socket.on('room:participantJoined', handleParticipantJoined);

    const handleStats = (stats: Pick<Participant, 'socketId' | 'latency' | 'jitter'>) => {
      setParticipants(prev => prev.map(p => p.socketId === stats.socketId
        ? { ...p, latency: stats.latency, jitter: stats.jitter } : p));
    };
    socket.on('room:participantStats', handleStats);

    const handleParticipantLeft = (socketId: string) => {
      const leaving = snapshotRef.current?.participants.find(p => p.socketId === socketId);
      if (leaving && socketId !== socket.id) {
        window.dispatchEvent(new CustomEvent("syncbeats:room-activity", {
          detail: { type: "leave", displayName: leaving.displayName }
        }));
      }
      setParticipants(prev => prev.filter(p => p.socketId !== socketId));
      // Clean up stale deviceSyncProgress for departed socket
      setDeviceSyncProgress(prev => {
        if (!(socketId in prev)) return prev;
        const copy = { ...prev };
        delete copy[socketId];
        return copy;
      });
      for (const activity of incomingActivities.current.values()) {
        if (activity.socketId === socketId && activity.status === 'active') publishIncoming({ ...activity, status: 'cancelled' });
      }
    };
    socket.on('room:participantLeft', handleParticipantLeft);

    const uploadExpiry = new Map<string, ReturnType<typeof setTimeout>>();
    const handleUploadProgress = ({ roomId: progressRoom, title, progress, status, operationId, socketId, trackUrl, indeterminate, error }: {
      roomId?: string; title: string; progress: number; status?: string; operationId?: string; socketId?: string;
      trackUrl?: string; indeterminate?: boolean; error?: string;
    }) => {
      if ((progressRoom && progressRoom !== roomId) || !Number.isFinite(progress)) return;
      if (socketId && !snapshotRef.current?.participants.some(p => p.socketId === socketId)) return;
      const id = `${socketId || 'legacy'}:${operationId || title}`;
      clearTimeout(uploadExpiry.get(id));
      uploadExpiry.delete(id);
      const activity: TrackActivity = { id, roomId, socketId, title, trackUrl, indeterminate, error,
        progress: Math.max(0, Math.min(100, progress)),
        status: status === 'failed' || status === 'cancelled' ? status : progress >= 100 || status === 'complete' ? 'complete' : 'active' };
      publishIncoming(activity);
      if (activity.status === 'active') {
        uploadExpiry.set(id, setTimeout(() => {
          uploadExpiry.delete(id);
          const latest = incomingActivities.current.get(id);
          if (latest?.status === 'active') publishIncoming({ ...latest, status: 'failed', error: 'The transfer stopped. Try adding the track again.' });
        }, 120_000));
      }
    };
    socket.on('room:upload_progress', handleUploadProgress);

    const handleSyncProgress = ({ roomId: progressRoom, socketId, progress, trackUrl }: {
      roomId?: string; socketId: string; progress: number; trackUrl?: string;
    }) => {
      if ((progressRoom && progressRoom !== roomId) || !Number.isFinite(progress)) return;
      if (trackUrl && !isSameTrack(trackUrl, snapshotRef.current?.trackUrl)) return;
      const participant = snapshotRef.current?.participants.find(p => p.socketId === socketId);
      if (!participant) return;
      if (participant.isReady || participant.isBlocked) progress = 100;
      setDeviceSyncProgress(prev => ({ ...prev, [socketId]: Math.max(0, Math.min(100, progress)) }));
    };
    socket.on('room:sync_progress', handleSyncProgress);
    socket.on('room:deviceSyncProgress', handleSyncProgress);

    const handleTitleResolved = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.ytId && detail?.title && audioRef.current.trackUrl) {
        if (audioRef.current.trackUrl.includes(detail.ytId)) {
          const queue = snapshotRef.current?.queue ?? [];
          const current = queue.find(item => isSameTrack(item.trackUrl, audioRef.current.trackUrl));
          // A fallback lookup must never overwrite the room's library metadata.
          loadAndSetTrack(audioRef.current.trackUrl, getTrackTitle(audioRef.current.trackUrl, queue), current?.artist || '');
        }
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("syncbeats:title-resolved", handleTitleResolved);
    }

    const handleTrackSet = ({ roomId: eventRoom, trackUrl, title }: { roomId?: string; trackUrl: string; title: string }) => {
      if (eventRoom && eventRoom !== roomId) return;
      if (isSameTrack(snapshotRef.current?.trackUrl, trackUrl)) loadAndSetTrack(trackUrl, title);
    };
    socket.on('room:trackSet', handleTrackSet);

    const handleQueueChangedNew = (update: QueueUpdate) => {
      if (!localOnlyModeRef.current && joinedRef.current) setSnapshot(prev => applyQueueUpdate(prev, update));
    };
    socket.on('room:queueChanged', handleQueueChangedNew);

    const validPlaybackEvent = (payload: { roomId?: string; roomInstanceId?: string }) =>
      joinedRef.current && (!payload.roomId || payload.roomId === roomId) &&
      (!payload.roomInstanceId || !snapshotRef.current?.roomInstanceId || payload.roomInstanceId === snapshotRef.current.roomInstanceId);
    const handleSchedule = (payload: PlaybackSchedulePayload) => {
      const current = snapshotRef.current;
      if (!current || !validPlaybackEvent(payload) || !Number.isFinite(payload.startEpoch)) return;
      applySnapshot({
        ...current, startEpoch: payload.startEpoch, pauseOffset: payload.fromPosition,
        playbackInstanceId: payload.playbackInstanceId ?? null,
        isPlaying: true, state: PlaybackState.PLAYING, pendingPlay: false,
        trackUrl: payload.trackUrl ?? current.trackUrl,
      });
    };
    socket.on('playback:schedule', handleSchedule);

    const handlePause = (payload: PlaybackPausePayload) => {
      const current = snapshotRef.current;
      if (!current || !validPlaybackEvent(payload)) return;
      applySnapshot({ ...current, startEpoch: null, pauseOffset: payload.pauseOffset,
        playbackInstanceId: null, isPlaying: false, pendingPlay: false, state: PlaybackState.PAUSED });
    };
    socket.on('playback:pause', handlePause);

    const handlePendingApproval = () => { stopJoinRetries?.(); setJoinStatus('pending'); };
    socket.on('room:joinPendingApproval', handlePendingApproval);

    const handleJoinApproved = () => setJoinStatus('joined');
    socket.on('room:joinApproved', handleJoinApproved);

    const handleJoinDenied = () => { stopJoinRetries?.(); setJoinStatus('denied'); };
    socket.on('room:joinDenied', handleJoinDenied);

    const handleRoomNotFound = ({ message }: { message?: string } = {}) => {
      stopJoinRetries?.();
      setNotFoundReason(message?.trim() || null);
      setJoinStatus('not_found');
    };
    socket.on('room:notFound', handleRoomNotFound);

    const handleRoomKicked = ({ reason }: { reason?: string } = {}) => {
      console.warn('[Room] Kicked from room:', reason);
      joinedRef.current = false;
      if (socket.connected) socket.emit('room:leave', { roomId });
      setJoinStatus('denied');

    };
    socket.on('room:kicked', handleRoomKicked);

    const handleHostJoinRequest = ({ socketId, userId, displayName, isNudge }: any) => {
      setPendingRequests(prev => {
        const existing = prev.find(r => (userId && r.userId === userId) || r.socketId === socketId);
        if (existing) {
          if (isNudge || existing.socketId !== socketId) {
            return [
              { ...existing, socketId, isNudge: isNudge || existing.isNudge },
              ...prev.filter(r => (userId && r.userId !== userId) && r.socketId !== socketId)
            ];
          }
          return prev;
        }
        return [...prev, { socketId, userId, displayName, isNudge }];
      });
    };
    socket.on('room:hostJoinRequest', handleHostJoinRequest);

    const handleJoinRequestResolved = ({ targetSocketId }: { targetSocketId: string }) => {
      setPendingRequests(prev => prev.filter(r => r.socketId !== targetSocketId));
    };
    socket.on('room:joinRequestResolved', handleJoinRequestResolved);

    const handleHostChanged = (newHostId: string | null) => {
      setSnapshot(prev => prev ? { ...prev, hostId: newHostId } : prev);
    };
    socket.on('room:hostChanged', handleHostChanged);

    const handleRoomReset = () => {
      sync.idle();
      audioRef.current.clearTrack();
      setSnapshot(prev => prev ? { ...prev, trackUrl: null, queue: [], isPlaying: false, state: PlaybackState.IDLE, startEpoch: null, pauseOffset: 0 } : prev);
      clearIncoming();
      setDeviceSyncProgress({});
    };
    socket.on('room:reset', handleRoomReset);


    const handleEqUpdate = ({ gains }: { gains: number[] }) => {
      if (gains && Array.isArray(gains) && audioRef.current?.setAllEqBands) {
        audioRef.current.setAllEqBands(gains);
      }
    };
    socket.on('room:eqUpdate', handleEqUpdate);

    // The server writes these for a person to read, so show them instead of
    // logging them where nobody looks. Auto-clears so a stale banner doesn't
    // outlive the problem.
    const handleError = ({ message }: { message?: string }) => {
      setLastError(message?.trim() || 'Something went wrong. Please try again.');
    };
    socket.on('error', handleError);

    const handleOnline = () => {
      if (authLoading || cancelled || localOnlyModeRef.current) return;
      if (socket.connected) handleConnect();
      else socket.connect();
    };
    window.addEventListener('online', handleOnline);

    if (!authLoading && !localOnlyModeRef.current) {
      if (socket.connected) handleConnect();
      else socket.connect();
    }
    const bootstrapGeneration = connectionGenerationRef.current;
    roomsApi.get(roomId).then(details => {
      if (!cancelled && !receivedSnapshotRef.current && bootstrapGeneration === connectionGenerationRef.current && !snapshotRef.current) applyRoomDetails(details);
    }).catch(() => {});

    // Note: NTP resync is owned by the dedicated self-scheduling useEffect above.
    // No duplicate interval here.

    return () => {
      cancelled = true;
      joinedRef.current = false;
      connectionGenerationRef.current++;
      if (socket.connected) socket.emit('room:leave', { roomId });
      for (const timer of uploadExpiry.values()) clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      window.removeEventListener('pageshow', refreshOnReturn);
      window.removeEventListener('online', refreshOnReturn);
      window.removeEventListener('syncbeats:title-resolved', handleTitleResolved);
      socket.off('room:upload_progress', handleUploadProgress);
      socket.off('room:sync_progress', handleSyncProgress);
      socket.off('room:deviceSyncProgress', handleSyncProgress);
      stopJoinRetries?.();
      window.removeEventListener('online', handleOnline);
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('room:snapshot', handleSnapshot);
      socket.off('room:stateChanged', handleStateChanged);
      socket.off('room:participantJoined', handleParticipantJoined);
      socket.off('room:participantStats', handleStats);
      socket.off('room:participantLeft', handleParticipantLeft);
      socket.off('room:trackSet', handleTrackSet);
      socket.off('room:reset', handleRoomReset);
      socket.off('playback:schedule', handleSchedule);
      socket.off('playback:pause', handlePause);
      socket.off('room:joinPendingApproval', handlePendingApproval);
      socket.off('room:joinApproved', handleJoinApproved);
      socket.off('room:joinDenied', handleJoinDenied);
      socket.off('room:notFound', handleRoomNotFound);
      socket.off('room:kicked', handleRoomKicked);
      socket.off('room:hostJoinRequest', handleHostJoinRequest);
      socket.off('room:joinRequestResolved', handleJoinRequestResolved);
      socket.off('room:hostChanged', handleHostChanged);
      socket.off('room:eqUpdate', handleEqUpdate);
      socket.off('error', handleError);
      socket.off('room:queueChanged', handleQueueChangedNew);
    };
  }, [applyRoomDetails, roomId, connectionAttempt, displayName, userId, authLoading, socket, runNtpBurst, getTrackTitle, loadAndSetTrack, setReady, setSnapshot, sync]);

  const startLocalPlayback = useCallback((trackUrl: string | null, title: string, artist: string, fromPosition = 0, shouldPlay = true) => {
    if (!trackUrl) {
      loadAndSetTrack(null, '');
      return;
    }
    loadAndSetTrack(trackUrl, title, artist);
    if (shouldPlay && playOnThisDeviceRef.current) {
      const now = Date.now();
      const instanceId = `local-play-${now}-${++localQueueCounterRef.current}`;
      void audioRef.current.scheduleStart({
        roomId,
        playbackInstanceId: instanceId,
        startEpoch: now - fromPosition * 1000,
        fromPosition,
        atEpoch: now + 50,
        trackUrl,
      }, 0);
    } else {
      audioRef.current.pauseAt(fromPosition);
    }
  }, [loadAndSetTrack, roomId]);

  const activateLocalIndex = useCallback((
    baseQueue: TrackQueueItem[],
    targetIndex: number,
    options: { resetPlayed?: boolean; shouldPlay?: boolean } = {}
  ) => {
    if (targetIndex < 0 || targetIndex >= baseQueue.length) return;
    const now = Date.now();
    const shouldPlay = options.shouldPlay ?? true;
    const updatedQueue = baseQueue.map((item, idx) => {
      if (options.resetPlayed) {
        return { ...item, isCurrent: idx === targetIndex, playedAt: undefined };
      }
      if (idx === targetIndex) {
        return { ...item, isCurrent: true, playedAt: undefined };
      }
      if (item.isCurrent) {
        return { ...item, isCurrent: false, playedAt: now };
      }
      return item;
    });
    const target = updatedQueue[targetIndex];
    const trackUrl = target.trackUrl ?? null;
    const instanceId = shouldPlay ? `local-${now}-${++localQueueCounterRef.current}` : null;
    setSnapshot(prev => prev ? {
      ...prev,
      queue: updatedQueue,
      queueVersion: (prev.queueVersion ?? 0) + 1,
      trackUrl,
      isPlaying: shouldPlay,
      state: shouldPlay ? PlaybackState.PLAYING : PlaybackState.PAUSED,
      startEpoch: shouldPlay ? now : null,
      pauseOffset: 0,
      playbackInstanceId: instanceId,
    } : prev);
    startLocalPlayback(trackUrl, target.title || getTrackTitle(trackUrl, updatedQueue), target.artist || '', 0, shouldPlay);
  }, [getTrackTitle, setSnapshot, startLocalPlayback]);

  const triggerLocalAutoplay = useCallback(async (playWhenAdded: boolean) => {
    if (!localOnlyModeRef.current || localPrefetchingAutoplayRef.current) return;
    const snap = snapshotRef.current;
    if (!snap || (snap.autoplay ?? true) === false || snap.repeatMode !== 'off') return;
    localPrefetchingAutoplayRef.current = true;
    try {
      let queryStr = '';
      try {
        const feed = await recommendationApi.feed();
        const picks = feed.sections.flatMap(s => s.picks || []);
        if (picks.length > 0) {
          const picked = picks[Math.floor(Math.random() * Math.min(picks.length, 6))];
          queryStr = picked.query || `${picked.name} song`;
        }
      } catch {
        // Fallback to active track artist/title
      }
      if (!queryStr) {
        const current = snap.queue.find(q => q.isCurrent) || snap.queue[snap.queue.length - 1];
        if (current?.artist) queryStr = `${current.artist} songs`;
        else if (current?.title) queryStr = `${current.title} mix`;
        else queryStr = 'top trending music songs';
      }
      const results = await roomsApi.searchYoutube(roomId, queryStr);
      if (!localOnlyModeRef.current) return;
      const latestSnap = snapshotRef.current;
      if (!latestSnap) return;
      const existingIds = new Set<string>();
      for (const item of latestSnap.queue) {
        const id = ytId(item.trackUrl || '') || item.trackUrl || '';
        if (id) existingIds.add(id);
      }
      for (const id of localRecentAutoplayRef.current) existingIds.add(id);

      interface YoutubeSearchHit {
        url?: string;
        id?: string;
        videoId?: string;
        title?: string;
        channelTitle?: string;
        artist?: string;
        thumbnail?: string;
        durationSec?: number;
        duration?: number;
      }

      const hitList: YoutubeSearchHit[] = Array.isArray(results) ? (results as YoutubeSearchHit[]) : [];
      const candidates = hitList.filter((r) => {
        const url = r.url || (r.id ? `youtube:${r.id}` : r.videoId ? `youtube:${r.videoId}` : '');
        const vid = ytId(url) || r.videoId || r.id || '';
        if (!vid || existingIds.has(vid)) return false;
        const dur = typeof r.durationSec === 'number' ? r.durationSec : typeof r.duration === 'number' ? r.duration : 0;
        if (dur > 0 && (dur < 60 || dur > 600)) return false;
        return true;
      }).slice(0, 2);

      if (candidates.length === 0) return;
      const now = Date.now();
      const addedItems: TrackQueueItem[] = candidates.map((r, idx) => {
        const vid = ytId(r.url || '') || r.videoId || r.id || '';
        localRecentAutoplayRef.current = [...localRecentAutoplayRef.current.slice(-30), vid];
        return {
          id: `local-auto-${now}-${++localQueueCounterRef.current}`,
          title: r.title || 'Autoplay Track',
          artist: r.channelTitle || r.artist || undefined,
          trackUrl: `youtube:${vid}`,
          fileName: r.title || vid,
          queueIndex: latestSnap.queue.length + idx,
          isCurrent: false,
          addedBy: displayName,
          createdAt: now + idx,
          thumbnail: r.thumbnail || undefined,
        };
      });

      const mergedQueue = [...latestSnap.queue, ...addedItems];
      const shouldStartNow = playWhenAdded && (!latestSnap.isPlaying || !latestSnap.trackUrl);
      if (shouldStartNow) {
        const targetIndex = latestSnap.queue.length;
        activateLocalIndex(mergedQueue, targetIndex, { shouldPlay: true });
      } else {
        setSnapshot(prev => prev ? {
          ...prev,
          queue: mergedQueue,
          queueVersion: (prev.queueVersion ?? 0) + 1,
        } : prev);
      }
    } catch {
      // Best-effort local autoplay
    } finally {
      localPrefetchingAutoplayRef.current = false;
    }
  }, [activateLocalIndex, displayName, roomId, setSnapshot]);

  const advanceLocalQueue = useCallback((reason: 'ended' | 'next') => {
    const snap = snapshotRef.current;
    if (!snap) return;
    const queue = snap.queue;
    const curIdx = queue.findIndex(q => q.isCurrent);
    if (reason === 'ended' && snap.repeatMode === 'track' && curIdx >= 0) {
      activateLocalIndex(queue, curIdx, { shouldPlay: true });
      return;
    }
    const afterCurrent = queue
      .map((item, idx) => ({ item, idx }))
      .filter(({ item, idx }) => !item.playedAt && !item.isCurrent && (curIdx < 0 || idx > curIdx));
    const fallbackUnplayed = afterCurrent.length > 0
      ? afterCurrent
      : queue.map((item, idx) => ({ item, idx })).filter(({ item }) => !item.playedAt && !item.isCurrent);

    if (fallbackUnplayed.length > 0) {
      const picked = snap.shuffle
        ? fallbackUnplayed[Math.floor(Math.random() * fallbackUnplayed.length)]
        : fallbackUnplayed[0];
      activateLocalIndex(queue, picked.idx, { shouldPlay: true });
      if (fallbackUnplayed.length <= 2 && (snap.autoplay ?? true) && snap.repeatMode === 'off') {
        void triggerLocalAutoplay(false);
      }
      return;
    }

    if (snap.repeatMode === 'all' && queue.length > 0) {
      const resetIdx = snap.shuffle ? Math.floor(Math.random() * queue.length) : 0;
      activateLocalIndex(queue, resetIdx, { resetPlayed: true, shouldPlay: true });
      return;
    }

    if ((snap.autoplay ?? true) && snap.repeatMode === 'off') {
      void triggerLocalAutoplay(true);
      return;
    }

    const now = Date.now();
    const updatedQueue = queue.map((item, idx) => idx === curIdx ? { ...item, isCurrent: false, playedAt: now } : item);
    setSnapshot(prev => prev ? {
      ...prev,
      queue: updatedQueue,
      isPlaying: false,
      state: PlaybackState.PAUSED,
      startEpoch: null,
      pauseOffset: 0,
    } : prev);
    audioRef.current.pauseAt(0);
  }, [activateLocalIndex, setSnapshot, triggerLocalAutoplay]);

  useEffect(() => {
    const handleAudioEnded = (event: Event) => {
      const detail = (event as CustomEvent<{ trackUrl?: string; playbackInstanceId?: string | null }>).detail;
      if (localOnlyModeRef.current) {
        if (!detail?.trackUrl) return;
        advanceLocalQueue('ended');
        return;
      }
      if (!detail?.trackUrl || !sync.complete(detail.trackUrl, detail.playbackInstanceId)) return;
      lastCompletionRef.current = { trackUrl: detail.trackUrl, playbackInstanceId: detail.playbackInstanceId };
      if (socket.connected && joinedRef.current) {
        socket.emit('playback:ended', { roomId, trackUrl: detail.trackUrl, playbackInstanceId: detail.playbackInstanceId ?? undefined });
      }
    };
    document.addEventListener('audioEnded', handleAudioEnded);
    return () => document.removeEventListener('audioEnded', handleAudioEnded);
  }, [roomId, socket, sync, advanceLocalQueue]);

  useEffect(() => {
    const checkInterval = setInterval(() => {
      if (localOnlyModeRef.current || !socket.connected || !joinedRef.current) return;
      const snap = snapshotRef.current;
      if (!snap || !snap.trackUrl) {
        if (reportedBlockedRef.current !== false) {
          reportedBlockedRef.current = false;
          socket.emit('playback:blocked', { roomId, blocked: false, muted: false });
        }
        return;
      }

      if (!playOnThisDeviceRef.current) {
        if (reportedBlockedRef.current !== true) {
          reportedBlockedRef.current = true;
          socket.emit('playback:blocked', { roomId, blocked: true, muted: true });
        }
        return;
      }

      const nowServer = Date.now() + clockOffsetRef.current;
      const isPastStart = snap.startEpoch == null || nowServer >= snap.startEpoch + (snap.pauseOffset ?? 0) * 1000;
      const shouldBePlaying = snap.isPlaying && isPastStart;

      // Local state is blocked if we should be playing but audio is not playing, or if we have a loading/playback error
      const isBlocked = !!(
        (shouldBePlaying && (audioRef.current.outputFailed ||
          (audioRef.current.isReady && !audioRef.current.isPlaying))) ||
        audioRef.current.error
      );

      if (reportedBlockedRef.current !== isBlocked) {
        reportedBlockedRef.current = isBlocked;
        socket.emit('playback:blocked', { roomId, blocked: isBlocked, muted: false });
      }
    }, 2000);

    return () => clearInterval(checkInterval);
  }, [roomId, socket]);

  // Sync local ready state with server if they differ (e.g. on repeat track)
  useEffect(() => {
    if (localOnlyModeRef.current || !playOnThisDeviceRef.current || !isConnected || !currentSocketId) return;
    const me = participants.find(p => p.socketId === currentSocketId);
    if (!me) return;

    const localReady = audioRef.current.isReadyForTrack(snapshotRef.current?.trackUrl ?? null);
    if (me.isReady === false && localReady) {
      setReady(true);
    }
  }, [participants, isConnected, currentSocketId, setReady]);

  useEffect(() => {
    if (!currentSocketId || !snapshot) return;
    const me = snapshot.participants.find(p => p.socketId === currentSocketId);
    if (me) audioRef.current.setVolume(me.volume);
  }, [snapshot, currentSocketId]);

  // Smart track prefetcher
  const prefetch = useTrackPrefetcher({
    snapshot,
    currentTime: audio.currentTime,
    duration: audio.duration,
    isCurrentReady: audio.isReady,
    roomId,
  });

  useEffect(() => {
    const trackUrl = snapshotRef.current?.trackUrl;
    if (!trackUrl || !socket.connected || !joinedRef.current || !isSameTrack(trackUrl, audio.trackUrl)) return;
    socket.emit('room:sync_progress', { roomId, trackUrl, progress: audio.isReady ? 100 : audio.downloadProgress });
  }, [socket, roomId, audio.trackUrl, audio.isReady, audio.downloadProgress, isConnected, joinStatus]);

  const emitCommand = useCallback((event: string, payload: Record<string, unknown> = {}) => {
    if (localOnlyModeRef.current || !socket.connected || !joinedRef.current) return;
    socket.emit(event, { roomId, ...payload });
  }, [roomId, socket]);
  const play = useCallback(() => {
    if (audioRef.current.retryIn > 0) return;
    if (localOnlyModeRef.current) {
      const snap = snapshotRef.current;
      if (!snap) return;
      if (audioRef.current.error) audioRef.current.retryTrack();
      if (!snap.trackUrl && snap.queue.length > 0) {
        const nextIdx = snap.queue.findIndex(q => !q.playedAt);
        activateLocalIndex(snap.queue, nextIdx >= 0 ? nextIdx : 0, { shouldPlay: true });
        return;
      }
      if (!snap.trackUrl) return;
      const offset = snap.pauseOffset ?? 0;
      const curItem = snap.queue.find(q => q.isCurrent || isSameTrack(q.trackUrl, snap.trackUrl));
      setSnapshot(prev => prev ? {
        ...prev,
        isPlaying: true,
        state: PlaybackState.PLAYING,
        startEpoch: Date.now() - offset * 1000,
      } : prev);
      startLocalPlayback(snap.trackUrl, curItem?.title || getTrackTitle(snap.trackUrl, snap.queue), curItem?.artist || '', offset, true);
      return;
    }
    if (!socket.connected || !joinedRef.current) return;
    if (audioRef.current.error) {
      audioRef.current.retryTrack();
      // Re-enter the readiness gate before play. A blocked solo listener would
      // otherwise cause the server to cancel playback before the retry loaded.
      if (playOnThisDeviceRef.current) {
        setReady(false);
        reportedBlockedRef.current = false;
        socket.emit('playback:blocked', { roomId, blocked: false, muted: false });
      }
    }
    const snap = snapshotRef.current;
    if (snap?.trackUrl?.startsWith('spotify-lazy:')) loadAndSetTrack(snap.trackUrl, getTrackTitle(snap.trackUrl, snap.queue));
    emitCommand('playback:play');
  }, [socket, roomId, setReady, emitCommand, loadAndSetTrack, getTrackTitle, activateLocalIndex, setSnapshot, startLocalPlayback]);
  const pause = useCallback(() => {
    if (localOnlyModeRef.current) {
      const pos = Math.max(0, audioRef.current.isPlaying ? audioRef.current.getTruePosition() : (snapshotRef.current?.pauseOffset ?? 0));
      audioRef.current.pauseAt(pos);
      setSnapshot(prev => prev ? {
        ...prev,
        isPlaying: false,
        state: PlaybackState.PAUSED,
        startEpoch: null,
        pauseOffset: pos,
      } : prev);
      return;
    }
    if (!socket.connected || !joinedRef.current) {
      pauseOnRejoinRef.current = true;
      sync.pause(audioRef.current.getTruePosition());
      return;
    }
    emitCommand('playback:pause', { positionMs: Math.round(audioRef.current.getTruePosition() * 1000) });
  }, [socket, emitCommand, sync, setSnapshot]);
  const seek = useCallback((position: number) => {
    if (localOnlyModeRef.current) {
      const posSec = Math.max(0, position / 1000);
      const snap = snapshotRef.current;
      const isNowPlaying = !!(snap?.isPlaying && playOnThisDeviceRef.current);
      setSnapshot(prev => prev ? {
        ...prev,
        pauseOffset: posSec,
        startEpoch: isNowPlaying ? Date.now() - posSec * 1000 : null,
      } : prev);
      if (isNowPlaying) {
        audioRef.current.playNow(posSec);
      } else {
        audioRef.current.pauseAt(posSec);
      }
      return;
    }
    emitCommand('playback:seek', { position });
  }, [emitCommand, setSnapshot]);
  const nextTrack = useCallback(() => {
    if (localOnlyModeRef.current) {
      advanceLocalQueue('next');
      return;
    }
    emitCommand('playback:next');
  }, [emitCommand, advanceLocalQueue]);
  const prevTrack = useCallback(() => {
    if (localOnlyModeRef.current) {
      const snap = snapshotRef.current;
      if (!snap || snap.queue.length === 0) return;
      const curPos = audioRef.current.getTruePosition();
      if (curPos > 3) {
        seek(0);
        return;
      }
      const curIdx = snap.queue.findIndex(q => q.isCurrent);
      let prevIdx = -1;
      for (let i = (curIdx > 0 ? curIdx - 1 : snap.queue.length - 1); i >= 0; i--) {
        if (i !== curIdx) { prevIdx = i; break; }
      }
      if (prevIdx >= 0) activateLocalIndex(snap.queue, prevIdx, { shouldPlay: true });
      else seek(0);
      return;
    }
    emitCommand('playback:prev');
  }, [emitCommand, seek, activateLocalIndex]);

  useEffect(() => {
    audioRef.current.setRoomCommands({ play, pause, seek, next: nextTrack, previous: prevTrack });
    return () => audioRef.current.setRoomCommands(null);
  }, [play, pause, seek, nextTrack, prevTrack]);

  const setParticipantVolume = useCallback((targetSocketId: string, volume: number) =>
    emitCommand('room:setParticipantVolume', { targetSocketId, volume }), [emitCommand]);

  const togglePrivate = useCallback((isPrivate: boolean) => emitCommand('room:togglePrivate', { isPrivate }), [emitCommand]);
  const approveJoin = useCallback((targetSocketId: string, displayName: string) => {
    if (!socket.connected || !joinedRef.current) return;
    emitCommand('room:approveJoin', { targetSocketId, displayName });
    setPendingRequests(prev => prev.filter(r => r.socketId !== targetSocketId));
  }, [socket, emitCommand]);
  const denyJoin = useCallback((targetSocketId: string) => {
    if (!socket.connected || !joinedRef.current) return;
    emitCommand('room:denyJoin', { targetSocketId });
    setPendingRequests(prev => prev.filter(r => r.socketId !== targetSocketId));
  }, [socket, emitCommand]);
  const notifyHost = useCallback(() => {
    if (socket.connected) socket.emit('room:notifyHost', { roomId, displayName });
  }, [socket, roomId, displayName]);

  const leave = useCallback(() => {
    joinedRef.current = false;
    sync.idle();
    audioRef.current.clearTrack();
    if (socket.connected) socket.emit('room:leave', { roomId });
    // Account updates keep using the shared connection outside this room.
  }, [socket, roomId, sync]);

  // Socket only — the REST twins do the same mutation, and firing both produced
  // two broadcasts for one user action.
  const removeFromQueue = useCallback((itemId: string) => {
    if (localOnlyModeRef.current) {
      const snap = snapshotRef.current;
      if (!snap) return;
      const target = snap.queue.find(q => q.id === itemId);
      const remaining = snap.queue.filter(q => q.id !== itemId);
      if (target?.isCurrent) {
        if (remaining.length > 0) {
          const nextIdx = remaining.findIndex(q => !q.playedAt);
          if (nextIdx >= 0) {
            activateLocalIndex(remaining, nextIdx, { shouldPlay: snap.isPlaying });
            return;
          }
        }
        loadAndSetTrack(null, '');
        setSnapshot(prev => prev ? { ...prev, queue: remaining, trackUrl: null, isPlaying: false, state: PlaybackState.IDLE, startEpoch: null, pauseOffset: 0 } : prev);
      } else {
        setSnapshot(prev => prev ? { ...prev, queue: remaining, queueVersion: (prev.queueVersion ?? 0) + 1 } : prev);
      }
      return;
    }
    emitCommand('room:removeFromQueue', { itemId });
  }, [emitCommand, activateLocalIndex, loadAndSetTrack, setSnapshot]);

  const jumpToTrack = useCallback((trackId: string) => {
    if (localOnlyModeRef.current) {
      const snap = snapshotRef.current;
      if (!snap) return;
      const idx = snap.queue.findIndex(q => q.id === trackId);
      if (idx >= 0) activateLocalIndex(snap.queue, idx, { shouldPlay: true });
      return;
    }
    emitCommand('playback:jumpTo', { trackId });
  }, [emitCommand, activateLocalIndex]);

  const toggleShuffle = useCallback(() => {
    if (localOnlyModeRef.current) {
      setSnapshot(prev => prev ? { ...prev, shuffle: !prev.shuffle } : prev);
      return;
    }
    emitCommand('room:toggleShuffle', { shuffle: !snapshotRef.current?.shuffle });
  }, [emitCommand, setSnapshot]);

  const toggleRepeat = useCallback(() => {
    const current = snapshotRef.current?.repeatMode ?? 'off';
    const next = current === 'off' ? 'all' : current === 'all' ? 'track' : 'off';
    if (localOnlyModeRef.current) {
      setSnapshot(prev => prev ? { ...prev, repeatMode: next } : prev);
      return;
    }
    emitCommand('room:toggleRepeat', { repeatMode: next });
  }, [emitCommand, setSnapshot]);

  const toggleAutoplay = useCallback(() => {
    const next = !(snapshotRef.current?.autoplay ?? true);
    if (localOnlyModeRef.current) {
      setSnapshot(prev => prev ? { ...prev, autoplay: next } : prev);
      return;
    }
    emitCommand('room:toggleAutoplay', { autoplay: next });
  }, [emitCommand, setSnapshot]);

  const reorderLocalQueue = useCallback((itemId: string, newIndex: number) => {
    setSnapshot(prev => {
      if (!prev) return prev;
      const oldIdx = prev.queue.findIndex(q => q.id === itemId);
      if (oldIdx < 0 || newIndex < 0 || newIndex >= prev.queue.length) return prev;
      const nextQueue = [...prev.queue];
      const [moved] = nextQueue.splice(oldIdx, 1);
      nextQueue.splice(newIndex, 0, moved);
      return { ...prev, queue: nextQueue, queueVersion: (prev.queueVersion ?? 0) + 1 };
    });
  }, [setSnapshot]);

  const clearLocalQueue = useCallback(() => {
    setSnapshot(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        queue: prev.queue.filter(q => q.isCurrent || q.playedAt),
        queueVersion: (prev.queueVersion ?? 0) + 1,
      };
    });
  }, [setSnapshot]);

  const enqueueLocalTrack = useCallback((
    track: { trackUrl: string; title: string; artist?: string; thumbnail?: string; metadataSource?: 'library' },
    shouldPlayNow: boolean
  ) => {
    const snap = snapshotRef.current;
    const baseQueue = snap?.queue ?? [];
    const now = Date.now();
    const newItem: TrackQueueItem = {
      id: `local-${now}-${++localQueueCounterRef.current}`,
      title: track.title,
      artist: track.artist,
      trackUrl: track.trackUrl,
      fileName: track.title,
      queueIndex: baseQueue.length,
      isCurrent: false,
      addedBy: displayName,
      createdAt: now,
      thumbnail: track.thumbnail,
      metadataSource: track.metadataSource,
    };
    const nextQueue = [...baseQueue, newItem];
    if (shouldPlayNow || !snap?.trackUrl) {
      activateLocalIndex(nextQueue, nextQueue.length - 1, { shouldPlay: true });
    } else {
      setSnapshot(prev => prev ? { ...prev, queue: nextQueue, queueVersion: (prev.queueVersion ?? 0) + 1 } : prev);
    }
  }, [activateLocalIndex, displayName, setSnapshot]);

  const setPlayOnThisDevice = useCallback((enabled: boolean) => {
    playOnThisDeviceRef.current = enabled;
    setPlayOnThisDeviceState(enabled);
    if (localOnlyModeRef.current) {
      const snap = snapshotRef.current;
      if (!enabled) {
        const pos = audioRef.current.isPlaying ? audioRef.current.getTruePosition() : (snap?.pauseOffset ?? 0);
        audioRef.current.pauseAt(pos);
      } else if (snap?.isPlaying && snap.trackUrl) {
        const elapsed = snap.startEpoch ? Math.max(0, (Date.now() - snap.startEpoch) / 1000) : (snap.pauseOffset ?? 0);
        audioRef.current.playNow(elapsed);
      }
      return;
    }
    sync.setLocalOutputEnabled(enabled);
    reportedBlockedRef.current = !enabled;
    if (socket.connected && joinedRef.current) {
      socket.emit('playback:blocked', { roomId, blocked: !enabled, muted: !enabled });
      if (enabled) {
        const snap = snapshotRef.current;
        const me = snap?.participants.find(p => p.socketId === socket.id);
        if (snap?.trackUrl && !me?.isReady && audioRef.current.isReadyForTrack(snap.trackUrl)) {
          setReady(true);
        }
      }
    }
  }, [roomId, setReady, socket, sync]);

  const setLocalOnlyMode = useCallback((enabled: boolean) => {
    if (localOnlyModeRef.current === enabled) return;
    if (enabled) {
      const snap = snapshotRef.current;
      const curPos = snap?.isPlaying && audioRef.current.isPlaying
        ? Math.max(0, audioRef.current.getTruePosition())
        : (snap?.pauseOffset ?? 0);
      const wasPlaying = !!(snap?.isPlaying && playOnThisDeviceRef.current);
      localOnlyModeRef.current = true;
      setLocalOnlyModeState(true);
      joinedRef.current = false;
      connectionGenerationRef.current++;
      if (socket.connected) {
        socket.emit('room:leave', { roomId });
        socket.disconnect();
      }
      setIsConnected(false);
      setIsReconnecting(false);
      setParticipants([]);
      const localSnap: RoomSnapshot = snap ? {
        ...snap,
        isPlaying: wasPlaying,
        state: wasPlaying ? PlaybackState.PLAYING : (snap.trackUrl ? PlaybackState.PAUSED : PlaybackState.IDLE),
        startEpoch: wasPlaying ? Date.now() - curPos * 1000 : null,
        pauseOffset: curPos,
        autoplay: snap.autoplay ?? true,
        participants: [],
      } : {
        roomId,
        trackUrl: null,
        position: 0,
        state: PlaybackState.IDLE,
        startEpoch: null,
        pauseOffset: 0,
        isPlaying: false,
        hostId: userId ?? null,
        timestamp: Date.now(),
        participants: [],
        queue: [],
        spatial: [],
        shuffle: false,
        repeatMode: 'off',
        autoplay: true,
      };
      setSnapshot(localSnap);
    } else {
      localOnlyModeRef.current = false;
      setLocalOnlyModeState(false);
      receivedSnapshotRef.current = false;
      hasClockSync.current = false;
      setJoinStatus('connecting');
      setIsReconnecting(false);
      sync.setLocalOutputEnabled(playOnThisDeviceRef.current);
      if (!socket.connected) socket.connect();
    }
  }, [roomId, setSnapshot, socket, sync, userId]);

  const resetRoom = useCallback(() => {
    if (localOnlyModeRef.current) {
      loadAndSetTrack(null, '');
      setSnapshot(prev => prev ? { ...prev, trackUrl: null, queue: [], isPlaying: false, state: PlaybackState.IDLE, startEpoch: null, pauseOffset: 0 } : prev);
      return;
    }
    emitCommand('room:reset');
  }, [emitCommand, loadAndSetTrack, setSnapshot]);

  const dismissError = useCallback(() => setLastError(null), []);

  // A banner that outlives the failure is worse than none — drop it after a
  // read's worth of time, unless the user dismissed it first.
  useEffect(() => {
    if (!lastError) return;
    const t = setTimeout(() => setLastError(null), 8000);
    return () => clearTimeout(t);
  }, [lastError]);

  return { snapshot, participants, isConnected, joinStatus, lastError, dismissError, notFoundReason, isReconnecting, pendingRequests, currentSocketId, clockOffset, allReady, play, pause, seek, nextTrack, prevTrack, setReady, setParticipantVolume, leave, togglePrivate, approveJoin, denyJoin, notifyHost, resetRoom, removeFromQueue, jumpToTrack, toggleShuffle, toggleRepeat, toggleAutoplay, playOnThisDevice, setPlayOnThisDevice, localOnlyMode, setLocalOnlyMode, enqueueLocalTrack, reorderLocalQueue, clearLocalQueue, syncInFlightRef, hasClockSync, incomingTrack, deviceSyncProgress, networkQuality, prefetch };
}
