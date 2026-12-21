"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Participant, JoinRequest, type TrackActivity } from "../lib/types";
import type { PrefetchState } from "../hooks/useTrackPrefetcher";

interface SyncCtx {
  clockOffset: number;
  setClockOffset: (v: number) => void;
  isRoomPlaying: boolean;
  setIsRoomPlaying: (v: boolean) => void;
  participants: Participant[];
  setParticipants: (v: Participant[]) => void;
  pendingPlay: boolean;
  setPendingPlay: (v: boolean) => void;
  incomingTrack: TrackActivity | null;
  setIncomingTrack: (v: TrackActivity | null) => void;
  pendingRequests: JoinRequest[];
  setPendingRequests: (v: JoinRequest[]) => void;
  hostId: string | null;
  setHostId: (v: string | null) => void;
  joinStatus: 'joined' | 'pending' | 'denied' | 'connecting' | 'not_found';
  setJoinStatus: (v: 'joined' | 'pending' | 'denied' | 'connecting' | 'not_found') => void;
  isPrivate: boolean;
  setIsPrivate: (v: boolean) => void;
  deviceSyncProgress: Record<string, number>;
  setDeviceSyncProgress: (fn: (prev: Record<string, number>) => Record<string, number>) => void;
  play: () => void;
  pause: () => void;
  seek: (ms: number) => void;
  nextTrack: () => void;
  prevTrack: () => void;
  setPlay: (fn: () => void) => void;
  setPause: (fn: () => void) => void;
  setSeek: (fn: (ms: number) => void) => void;
  setNextTrack: (fn: () => void) => void;
  setPrevTrack: (fn: () => void) => void;
  prefetch: PrefetchState;
  setPrefetch: (v: PrefetchState) => void;
  localOnlyMode: boolean;
  setLocalOnlyMode: (v: boolean) => void;
  playOnThisDevice: boolean;
  setPlayOnThisDevice: (v: boolean) => void;
  enqueueLocalTrack: (track: { trackUrl: string; title: string; artist?: string; thumbnail?: string; metadataSource?: 'library' }, playNow: boolean) => void;
  setEnqueueLocalTrack: (fn: (track: { trackUrl: string; title: string; artist?: string; thumbnail?: string; metadataSource?: 'library' }, playNow: boolean) => void) => void;
}

const Ctx = createContext<SyncCtx>({
  clockOffset: 0, setClockOffset: () => {},
  isRoomPlaying: false, setIsRoomPlaying: () => {},
  participants: [], setParticipants: () => {},
  pendingPlay: false, setPendingPlay: () => {},
  incomingTrack: null, setIncomingTrack: () => {},
  pendingRequests: [], setPendingRequests: () => {},
  hostId: null, setHostId: () => {},
  joinStatus: 'connecting', setJoinStatus: () => {},
  isPrivate: false, setIsPrivate: () => {},
  deviceSyncProgress: {}, setDeviceSyncProgress: () => {},
  play: () => {}, pause: () => {}, seek: () => {}, nextTrack: () => {}, prevTrack: () => {},
  setPlay: () => {}, setPause: () => {}, setSeek: () => {}, setNextTrack: () => {}, setPrevTrack: () => {},
  prefetch: { nextTrackProgress: 0, nextTrackTitle: null, isPrefetching: false },
  setPrefetch: () => {},
  localOnlyMode: false,
  setLocalOnlyMode: () => {},
  playOnThisDevice: true,
  setPlayOnThisDevice: () => {},
  enqueueLocalTrack: () => {},
  setEnqueueLocalTrack: () => {},
});

export function SyncProvider({ children }: { children: ReactNode }) {
  const [clockOffset, setClockOffset] = useState(0);
  const [isRoomPlaying, setIsRoomPlaying] = useState(false);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [pendingPlay, setPendingPlay] = useState(false);
  const [incomingTrack, setIncomingTrack] = useState<TrackActivity | null>(null);
  const [pendingRequests, setPendingRequests] = useState<JoinRequest[]>([]);
  const [hostId, setHostId] = useState<string | null>(null);
  const [joinStatus, setJoinStatus] = useState<'joined' | 'pending' | 'denied' | 'connecting' | 'not_found'>('connecting');
  const [isPrivate, setIsPrivate] = useState(false);
  const [deviceSyncProgress, setDeviceSyncProgress] = useState<Record<string, number>>({});
  const [play, setPlay] = useState<() => void>(() => () => {});
  const [pause, setPause] = useState<() => void>(() => () => {});
  const [seek, setSeek] = useState<(ms: number) => void>(() => () => {});
  const [nextTrack, setNextTrack] = useState<() => void>(() => () => {});
  const [prevTrack, setPrevTrack] = useState<() => void>(() => () => {});
  const [prefetch, setPrefetch] = useState<PrefetchState>({ nextTrackProgress: 0, nextTrackTitle: null, isPrefetching: false });
  const [localOnlyMode, setLocalOnlyMode] = useState(false);
  const [playOnThisDevice, setPlayOnThisDevice] = useState(true);
  const [enqueueLocalTrack, setEnqueueLocalTrack] = useState<(track: { trackUrl: string; title: string; artist?: string; thumbnail?: string; metadataSource?: 'library' }, playNow: boolean) => void>(() => () => {});

  return (
    <Ctx.Provider value={{
      clockOffset, setClockOffset,
      isRoomPlaying, setIsRoomPlaying,
      participants, setParticipants,
      pendingPlay, setPendingPlay,
      incomingTrack, setIncomingTrack,
      pendingRequests, setPendingRequests,
      hostId, setHostId,
      joinStatus, setJoinStatus,
      isPrivate, setIsPrivate,
      deviceSyncProgress, setDeviceSyncProgress,
      play, setPlay, pause, setPause, seek, setSeek, nextTrack, setNextTrack, prevTrack, setPrevTrack,
      prefetch, setPrefetch,
      localOnlyMode, setLocalOnlyMode,
      playOnThisDevice, setPlayOnThisDevice,
      enqueueLocalTrack, setEnqueueLocalTrack,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSyncInfo() {
  return useContext(Ctx);
}
