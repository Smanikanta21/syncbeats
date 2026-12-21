"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useAuth } from "../../context/AuthContext";
import { useUpload } from "../../context/UploadContext";
import { useAsync } from "../../hooks/useAsync";
import { roomsApi, getServerUrl, getAuthToken, youtubeApi, historyApi, accountPlaylistsApi } from "../../lib/api";
import { useAccountRevalidation } from '../../hooks/useAccountRevalidation';
import { playlistSummaryForView, playlistTracksForView } from '../../lib/playlistData';
import { motion, AnimatePresence } from "framer-motion";
import { ChevronLeft, Search, Upload, Loader2, CheckCircle2, AlertCircle, Plus, Play, Trash2, MoreHorizontal, Edit2, X, Check, Camera, Music, Sparkles } from "lucide-react";
import { cn } from "../../lib/utils";
import { SearchSkeleton } from "../loaders/SearchSkeleton";
import { AppFeedback } from "../feedback/AppFeedback";

import { PlayOrEnqueueModal } from "./PlayOrEnqueueModal";
import { AddToPlaylistModal } from "./AddToPlaylistModal";
import { getSocket } from "../../lib/socket";
import { useVisualizer } from "../../context/VisualizerContext";

import { useRoomSearch } from "../../context/RoomSearchContext";
import { useSyncInfo } from "../../context/SyncContext";

interface SearchTabProps {
  roomId: string;
  initialMode: "youtube" | "spotify" | null;
  onBack: () => void;
  onResultsCountChange?: (count: number) => void;
  onModeChange?: (mode: "youtube" | "spotify" | null) => void;
  onLoadingStateChange?: (isLoading: boolean) => void;
  isSearchOnly?: boolean;
  onSuccess?: () => void;
  onPlaylistViewChange?: (isViewing: boolean) => void;
  onImportingStateChange?: (isImporting: boolean) => void;
  onHasContentChange?: (hasContent: boolean) => void;
  onErrorStateChange?: (error: string | null) => void;
  isPlaying?: boolean;
  hasTrack?: boolean;
}

const SPRING = { type: "spring", stiffness: 350, damping: 30 } as any;

// lucide-react v1 dropped brand icons, so the YouTube mark is a local glyph.
const YoutubeGlyph = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
  </svg>
);

export function SearchTab({ roomId, initialMode, onBack, onResultsCountChange, onModeChange, onLoadingStateChange, isSearchOnly, onSuccess, onPlaylistViewChange, onImportingStateChange, onHasContentChange, onErrorStateChange, isPlaying = false, hasTrack = false }: SearchTabProps) {
  const { token, user } = useAuth();
  const upload = useUpload();
  const { localOnlyMode, enqueueLocalTrack } = useSyncInfo();
  const scrollRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<"youtube" | "spotify" | null>(initialMode || "youtube");
  const { query, setQuery } = useRoomSearch(roomId);

  useEffect(() => {
    setMode(initialMode || "youtube");
  }, [initialMode]);

  // YouTube State
  const [ytResults, setYtResults] = useState<any[]>([]);
  const [dbResults, setDbResults] = useState<any[]>([]);
  const [ytSuggestions, setYtSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [enqueuing, setEnqueuing] = useState<string | null>(null);
  const [addedSongs, setAddedSongs] = useState<Set<string>>(new Set());
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Spotify State
  const [spResults, setSpResults] = useState<any[]>([]);
  const [mySpotifyPlaylists, setMySpotifyPlaylists] = useState<any[]>([]);
  const [myYoutubePlaylists, setMyYoutubePlaylists] = useState<any[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const playlistGeneration = useRef(0);
  const [selectedPlaylistId, setSelectedPlaylistIdState] = useState<string | null>(null);
  const setSelectedPlaylistId = useCallback((id: string | null) => {
    playlistGeneration.current += 1;
    setSelectedPlaylistIdState(id);
  }, []);
  const [selectedPlaylistData, setSelectedPlaylistData] = useState<any>(null);
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [importing, setImporting] = useState(false);
  const [spError, setSpError] = useState<string | null>(null);
  const [importStage, setImportStage] = useState<"scraping" | "indexing" | "enriching" | "downloading" | "complete" | "done">("scraping");
  const [importProgress, setImportProgress] = useState(0);
  const [importStats, setImportStats] = useState<{ total: number; playlistName?: string; playlistId?: string; coverUrl?: string }>({ total: 0 });
  const [importAbortController, setImportAbortController] = useState<AbortController | null>(null);

  // Single-flight async wrappers — prevents duplicate API calls on rapid clicks
  const enqueueAsync = useAsync(async (playlistId: string, source?: string) => {
    if (!token || !roomId) throw new Error('Not authenticated');

    let body: any = { playlistId };

    if (source === "youtube") {
      const tracksData = await youtubeApi.getPlaylistItems(playlistId);
      if (!tracksData || tracksData.length === 0) throw new Error('Playlist is empty or private.');
      body.tracks = tracksData;
    }

    const res = await fetch(`/api/rooms/${roomId}/enqueue-playlist`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to add playlist to queue.");
    }
    return res.json();
  });

  const handleSpotifyImport = async (url: string) => {
    if (!token) return;
    const controller = new AbortController();
    setImportAbortController(controller);
    const urlLower = url.toLowerCase();
    if (!urlLower.includes("spotify.com") && !urlLower.startsWith("spotify:")) {
      setSpError("Please enter a valid Spotify playlist URL.");
      return;
    }
    setImporting(true);
    setSpError(null);
    setImportStage("scraping");
    setImportProgress(5);
    setImportStats({ total: 0 });

    upload.setActiveImport({
      playlistName: "Importing Playlist...",
      progress: 5,
      stage: "scraping",
      totalTracks: 0,
      isImporting: true,
    });

    try {
      const response = await fetch(`/api/bridge/import`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ playlistUrl: url }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.details || errData.error || "Failed to import Spotify playlist.");
      }

      if (!response.body) throw new Error("No response body for SSE stream.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let totalTracks = 0;
      let playlistId = "";
      let playlistName = "Spotify Playlist";

      setImportProgress(15);
      setImportStage("indexing");
      upload.setActiveImport(curr => curr ? { ...curr, progress: 15, stage: "indexing" } : null);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          const lines = part.split("\n");
          let eventName = "";
          let dataStr = "";
          for (const line of lines) {
            if (line.startsWith("event: ")) eventName = line.slice(7).trim();
            if (line.startsWith("data: ")) dataStr = line.slice(6).trim();
          }
          if (!dataStr) continue;
          let data: any;
          try { data = JSON.parse(dataStr); } catch { continue; }

          if (eventName === "metadata") {
            totalTracks = data.totalTracks || 0;
            playlistId = data.playlistId || "";
            playlistName = data.playlistName || "Imported Playlist";
            setImportStats(prev => ({ ...prev, total: totalTracks }));
            setImportStage("downloading");
            upload.setActiveImport(curr => curr ? { ...curr, playlistName, playlistId, totalTracks, stage: "downloading" } : null);
          } else if (eventName === "progress") {
            setImportStats(prev => ({ ...prev, processed: data.processed, success: data.success, failed: data.failed }));
            const p = totalTracks > 0 ? 15 + Math.floor((data.processed / totalTracks) * 85) : 50;
            setImportProgress(p);
            upload.setActiveImport(curr => curr ? { ...curr, progress: p } : null);
          } else if (eventName === "complete") {
            setImportStage("complete");
            setImportProgress(100);
            upload.setActiveImport(curr => curr ? { ...curr, progress: 100, stage: "complete" } : null);
            setSpError(null);
            setTimeout(() => {
              setImporting(false);
              upload.setActiveImport(null);
              setQuery("");
              if (onSuccess) onSuccess();
            }, 1000);
          } else if (eventName === "error") {
            throw new Error(data.message || "Import failed mid-stream");
          }
        }
      }
    } catch (err: any) {
      if (err.name === "AbortError") {
        setSpError("Import cancelled.");
      } else {
        console.error(err);
        setSpError(err.message || "Failed to import playlist. Please try again.");
      }
      setImporting(false);
      upload.setActiveImport(null);
    } finally {
      setImportAbortController(null);
    }
  };

  const importAsync = useAsync(async (url: string) => {
    if (!token) throw new Error('Not authenticated');
    return handleSpotifyImport(url);
  });

  // Playlist Edit/Delete State
  const [playlistToDelete, setPlaylistToDelete] = useState<string | null>(null);
  const [isDeletingPlaylist, setIsDeletingPlaylist] = useState(false);
  const [isEditingPlaylist, setIsEditingPlaylist] = useState(false);
  const [editName, setEditName] = useState("");
  const [editCoverUrl, setEditCoverUrl] = useState("");
  const [isSavingPlaylist, setIsSavingPlaylist] = useState(false);
  const [isFixingMetadata, setIsFixingMetadata] = useState(false);
  const [trackForPlaylistAdd, setTrackForPlaylistAdd] = useState<{ id: string; title: string; thumbnail?: string; artist?: string } | null>(null);

  useEffect(() => {
    onImportingStateChange?.(importing);
  }, [importing, onImportingStateChange]);

  useEffect(() => {
    const hasContent = !!(spError || downloadError || query.includes("spotify.com/playlist/"));
    onHasContentChange?.(hasContent);
  }, [spError, downloadError, query, onHasContentChange]);

  // Upload State
  const [uploadQueue, setUploadQueue] = useState<{ id: string, name: string, status: "pending" | "uploading" | "done" | "error" }[]>([]);

  const handleUploadFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    const fileIds = files.map(f => ({ id: Math.random().toString(36).substr(2, 9), name: f.name, status: "pending" as const }));
    setUploadQueue(prev => [...prev, ...fileIds]);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const fid = fileIds[i].id;
      setUploadQueue(prev => prev.map(item => item.id === fid ? { ...item, status: "uploading" } : item));
      try {
        await upload.uploadFile(file, roomId!);
        setUploadQueue(prev => prev.map(item => item.id === fid ? { ...item, status: "done" } : item));
        onSuccess?.();
        setTimeout(() => {
          setUploadQueue(prev => prev.filter(item => item.id !== fid));
        }, 3000);
      } catch (err) {
        console.error(err);
        setUploadQueue(prev => prev.map(item => item.id === fid ? { ...item, status: "error" } : item));
      }
    }
  }, [roomId, upload, onSuccess]);

  const [selectedIndex, setSelectedIndex] = useState(-1);

  // Reset provider results when mode changes; keep the shared room query.
  useEffect(() => {
    setYtResults([]);
    setSpResults([]);
    setDbResults([]);
    setMySpotifyPlaylists([]);
    setSelectedPlaylistId(null);
    setSelectedPlaylistData(null);
    setYtSuggestions([]);
    setShowSuggestions(false);
    setSelectedIndex(0);
    setDownloadError(null);
    setSpError(null);
    onModeChange?.(mode);
  }, [mode, onModeChange]);

  const displayedSpotifyPlaylists = useMemo(() => {
    if (mode !== "spotify" || selectedPlaylistId) return [];
    if (!query.trim()) return mySpotifyPlaylists;
    const q = query.trim().toLowerCase();
    return mySpotifyPlaylists.filter(p =>
      p.name?.toLowerCase().includes(q) ||
      p.description?.toLowerCase().includes(q) ||
      p.tracks?.some((t: any) => t.song?.title?.toLowerCase().includes(q))
    );
  }, [mode, selectedPlaylistId, query, mySpotifyPlaylists]);

  const displayedYoutubePlaylists = useMemo(() => {
    if (mode !== "youtube" || selectedPlaylistId) return [];
    if (!query.trim()) return myYoutubePlaylists;
    const q = query.trim().toLowerCase();
    return myYoutubePlaylists.filter(p =>
      p.title?.toLowerCase().includes(q) ||
      p.name?.toLowerCase().includes(q)
    );
  }, [mode, selectedPlaylistId, query, myYoutubePlaylists]);

  const activeSearch = useRef<{ term: string; controller: AbortController } | null>(null);

  useEffect(() => () => activeSearch.current?.controller.abort(), [mode, roomId]);

  useEffect(() => {
    const term = query.trim();
    // Selecting a suggestion changes the input and submits in the same turn.
    if (!term || activeSearch.current?.term !== term || activeSearch.current.controller.signal.aborted) {
      activeSearch.current?.controller.abort();
      activeSearch.current = null;
      setIsSearching(false);
      setYtResults([]);
      setSpResults([]);
      setDbResults([]);
      setSelectedIndex(0);
    }
    if (!term) return;

    const spotify = mode === "spotify";
    if (spotify ? /^(http|spotify:)/i.test(term) : !showSuggestions) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      if (spotify) {
        setIsSearching(true);
        const results = await roomsApi.searchSpotifyPlaylists(term, signal);
        if (!signal.aborted) {
          setSpResults(results);
          setIsSearching(false);
        }
      } else {
        const results = await roomsApi.suggestYoutube(term, signal).catch(() => []);
        if (!signal.aborted) {
          setYtSuggestions(results);
          setSelectedIndex(0);
        }
      }
    }, spotify ? 200 : 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, mode, roomId, showSuggestions]);

  const [youtubeConnected, setYoutubeConnected] = useState<boolean | null>(null);

  useEffect(() => {
    if (mode === "youtube" && user?.id) {
      youtubeApi.getStatus().then(res => setYoutubeConnected(res.connected)).catch(() => setYoutubeConnected(false));
    }
  }, [mode, user?.id]);

  // Manual fetch — the library used to load itself the moment the search input
  // opened, spending a YouTube API call on every open. The button beside Upload
  // asks for it now. No connection check here: when disconnected that button
  // renders as a connect link instead, and the panel below explains the state.
  const [ytFetched, setYtFetched] = useState(false);
  const loadYoutubePlaylists = useCallback(async () => {
    if (loadingPlaylists) return;
    const sessionToken = getAuthToken();
    if (!sessionToken) return;
    setLoadingPlaylists(true);
    try {
      const data = await youtubeApi.getUserYoutubePlaylists();
      if (getAuthToken() !== sessionToken) return;
      setMyYoutubePlaylists(previous => [
        ...previous.filter(playlist => playlist.source !== 'YOUTUBE'),
        ...(data || []).filter(playlist => playlist.source === 'YOUTUBE'),
      ]);
      setYtFetched(true);
    } finally {
      if (getAuthToken() === sessionToken) setLoadingPlaylists(false);
    }
  }, [loadingPlaylists]);

  const refreshAccountLibrary = async () => {
    const sessionToken = getAuthToken();
    if (!user?.id || !sessionToken) return;
    const selected = selectedPlaylistId;
    const generation = playlistGeneration.current;
    const ownedSelection = mySpotifyPlaylists.some(playlist => playlist.id === selected)
      || myYoutubePlaylists.some(playlist => playlist.id === selected && playlist.source !== 'YOUTUBE');
    setLoadingPlaylists(true);
    try {
      const data = await accountPlaylistsApi.summaries();
      if (getAuthToken() !== sessionToken) return;
      const summaries = data.playlists.map(playlistSummaryForView);
      setMySpotifyPlaylists(summaries.filter(playlist => playlist.sourceType === 'SPOTIFY'));
      setMyYoutubePlaylists(previous => [
        ...summaries.filter(playlist => playlist.sourceType !== 'SPOTIFY'),
        ...previous.filter(playlist => playlist.source === 'YOUTUBE'),
      ]);
      setYtFetched(true);
      if (!selected || generation !== playlistGeneration.current) return;
      const summary = summaries.find(playlist => playlist.id === selected);
      if (!summary && ownedSelection) {
        setSelectedPlaylistId(null);
        setSelectedPlaylistData(null);
        setLoadingPlaylist(false);
      } else if (summary) {
        const detailGeneration = ++playlistGeneration.current;
        try {
          const detail = await roomsApi.getPlaylist(selected);
          if (detailGeneration === playlistGeneration.current && getAuthToken() === sessionToken) {
            setSelectedPlaylistData({ ...summary, tracks: playlistTracksForView(detail.tracks || [], summary.thumbnail) });
          }
        } finally {
          if (detailGeneration === playlistGeneration.current && getAuthToken() === sessionToken) {
            setLoadingPlaylist(false);
          }
        }
      }
    } catch (error) {
      if (getAuthToken() === sessionToken) setSpError(error instanceof Error ? error.message : 'Could not refresh your library.');
    } finally {
      if (getAuthToken() === sessionToken) setLoadingPlaylists(false);
    }
  };

  useAccountRevalidation(user?.id, ['playlists'], refreshAccountLibrary, {
    viewKey: mode + (trackForPlaylistAdd ? ':add' : ':library'),
  });

  // Opening the add modal revalidates the shared account library above.

  const isLoading = (mode !== "spotify" && isSearching) || loadingPlaylists || loadingPlaylist || importing || enqueuing !== null;

  useEffect(() => {
    onLoadingStateChange?.(isLoading);
  }, [isLoading, onLoadingStateChange]);

  useEffect(() => {
    onPlaylistViewChange?.(!!selectedPlaylistId);
  }, [selectedPlaylistId, onPlaylistViewChange]);

  const activeError = downloadError || spError;
  useEffect(() => {
    onErrorStateChange?.(activeError);
  }, [activeError, onErrorStateChange]);

  useEffect(() => {
    if (!onResultsCountChange) return;
    let total = 0;
    if (mode === "spotify") {
      if (selectedPlaylistId) {
        total = selectedPlaylistData?.tracks?.length || 1;
      } else {
        total = displayedSpotifyPlaylists.length + spResults.length;
      }
    } else {
      if (!query.trim()) {
        total = displayedYoutubePlaylists.length + uploadQueue.length;
      } else {
        total = (showSuggestions && ytSuggestions.length > 0 ? ytSuggestions.length : ytResults.length) + spResults.length + dbResults.length + uploadQueue.length;
      }
    }
    onResultsCountChange(total);
  }, [isSearching, loadingPlaylists, loadingPlaylist, showSuggestions, ytSuggestions.length, ytResults.length, spResults.length, dbResults.length, uploadQueue.length, mySpotifyPlaylists.length, displayedSpotifyPlaylists.length, displayedYoutubePlaylists.length, mode, query, onResultsCountChange, selectedPlaylistId, selectedPlaylistData]);

  const performSearch = async (input: string) => {
    const q = input.trim();
    if (!q) return;
    activeSearch.current?.controller.abort();
    setShowSuggestions(false);
    setYtSuggestions([]);
    setDownloadError(null);
    setSpError(null);
    setSelectedIndex(0);
    setYtResults([]);
    setDbResults([]);
    setSpResults([]);
    setIsSearching(false);

    const spotifyPlaylistUrl = q.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[^/]+\/)?playlist\/([a-zA-Z0-9]+)(?:[/?#]|$)/i);
    if (spotifyPlaylistUrl) {
      setMode("spotify");
      handleSpotifyImport(`https://open.spotify.com/playlist/${spotifyPlaylistUrl[1]}`);
      return;
    }
    if (mode !== "spotify" && q.startsWith("http") && q.includes("youtube.com/playlist")) {
      handleYoutubeImport(q);
      return;
    }
    if (mode !== "youtube" && (/^spotify:/i.test(q) || (q.startsWith("http") && (mode === "spotify" || q.includes("spotify.com"))))) {
      handleSpotifyImport(q);
      return;
    }
    if (user?.id && !/^https?:\/\//i.test(q) && mode !== "spotify") void historyApi.logSearch(user.id, q.slice(0, 200)).catch(() => {});

    const controller = new AbortController();
    activeSearch.current = { term: q, controller };
    const { signal } = controller;
    setIsSearching(true);
    // Reveal each source independently. A slow provider must never hide a catalog hit.
    const publish = async <T,>(request: Promise<T[]>, update: (rows: T[]) => void) => {
      const rows = await request.catch(() => []);
      if (!signal.aborted && rows.length) {
        update(rows);
        setIsSearching(false);
      }
    };
    await Promise.all([
      mode !== "spotify" && publish(roomsApi.searchLocalSongs(q, signal).then(data => data.results || []), setDbResults),
      mode !== "spotify" && publish(roomsApi.searchYoutube(roomId, q, signal), setYtResults),
      mode !== "youtube" && publish(roomsApi.searchSpotifyPlaylists(q, signal), setSpResults),
    ]);
    if (!signal.aborted) setIsSearching(false);
  };

  const handleSpotifySearchEnqueue = async (spotifyUrl: string) => {
    setSpError(null);
    try {
      const playlistId = await importAsync.run(spotifyUrl);
      if (playlistId) {
        await enqueueAsync.run(playlistId);
        onSuccess?.();
      }
    } catch (e: any) {
      setSpError(e?.message || "Failed to import and add playlist to queue.");
    }
  };

  const handleYoutubeImport = async (url: string) => {
    if (!token) return;
    const controller = new AbortController();
    setImportAbortController(controller);
    const urlLower = url.toLowerCase();
    if (!urlLower.includes("youtube.com/playlist") && !urlLower.includes("youtu.be/")) {
      setSpError("Please enter a valid YouTube public playlist URL.");
      return;
    }
    setImporting(true);
    setSpError(null);
    setImportStage("scraping");
    setImportProgress(5);
    setImportStats({ total: 0 });

    upload.setActiveImport({
      playlistName: "Importing Playlist...",
      progress: 5,
      stage: "scraping",
      totalTracks: 0,
      isImporting: true,
    });

    try {
      const response = await fetch(`/api/bridge/import-youtube`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ playlistUrl: url }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.details || errData.error || "Failed to import YouTube playlist.");
      }

      if (!response.body) throw new Error("No response body for SSE stream.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let totalTracks = 0;
      let playlistId = "";
      let playlistName = "YouTube Playlist";
      let coverUrl: string | undefined;

      // Bump progress bar to "fetching" stage while we await first event
      setImportProgress(15);
      setImportStage("indexing");
      upload.setActiveImport(curr => curr ? { ...curr, progress: 15, stage: "indexing" } : null);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          const lines = part.split("\n");
          let eventName = "";
          let dataStr = "";
          for (const line of lines) {
            if (line.startsWith("event: ")) eventName = line.slice(7).trim();
            if (line.startsWith("data: ")) dataStr = line.slice(6).trim();
          }
          if (!dataStr) continue;
          let data: any;
          try { data = JSON.parse(dataStr); } catch { continue; }

          if (eventName === "start") {
            totalTracks = data.total || 0;
            playlistId = data.playlistId || "";
            playlistName = data.playlistName || "YouTube Playlist";
            coverUrl = data.coverUrl;
            setImportStats({ total: totalTracks, playlistName, playlistId, coverUrl });
            setImportStage("enriching");
            upload.setActiveImport(curr => curr ? {
              ...curr,
              playlistId,
              playlistName,
              stage: "enriching",
              totalTracks,
              progress: 10,
            } : null);
            setImportProgress(10);

          } else if (eventName === "progress") {
            const imported: number = data.imported || 0;
            const total: number = data.total || totalTracks || 1;
            const pct = Math.round((imported / total) * 100);
            const currentTitle: string = data.currentTitle || "";
            setImportProgress(pct);
            setImportStats(prev => ({ ...prev, total: imported, playlistName, playlistId, coverUrl }));
            upload.setActiveImport(curr => curr ? {
              ...curr,
              progress: pct,
              totalTracks: imported,
              currentTitle,
            } : null);

          } else if (eventName === "done") {
            const finalTotal: number = data.totalTracks || totalTracks;
            playlistId = data.playlistId || playlistId;
            playlistName = data.playlistName || playlistName;
            coverUrl = data.coverUrl || coverUrl;
            setImportProgress(100);
            setImportStage("done");
            const finalStats = { total: finalTotal, playlistName, playlistId, coverUrl };
            setImportStats(finalStats);
            upload.setActiveImport({
              playlistId,
              playlistName,
              progress: 100,
              stage: "done",
              totalTracks: finalTotal,
              isImporting: false,
            });

            try {
              const plRes = (await accountPlaylistsApi.summaries()).playlists
                .filter(playlist => playlist.sourceType === 'SPOTIFY').map(playlistSummaryForView);
              if (plRes && Array.isArray(plRes)) setMySpotifyPlaylists(plRes);
            } catch {}

            setQuery("");
            onSuccess?.();

          } else if (eventName === "error") {
            throw new Error(data.error || "Import failed on server.");
          }
        }
      }
    } catch (err: any) {
      upload.setActiveImport(null);
      if (err.name === 'AbortError') return;
      setSpError(err.message || "Something went wrong during YouTube import.");
    } finally {
      setImporting(false);
    }
  };

  // handleSpotifyEnqueue: now a thin wrapper — actual logic in enqueueAsync above
  const handleSpotifyEnqueue = useCallback(async (playlistId: string, source?: string) => {
    setSpError(null);
    setEnqueuing(playlistId);
    try {
      const res = await enqueueAsync.run(playlistId, source);
      // Server dedups, so replaying a queued playlist returns its existing first
      // item — jump to it rather than counting on the enqueue to start playback.
      if (res?.item?.id && roomId) {
        getSocket().emit("playback:jumpTo", { roomId, trackId: res.item.id });
      }
      onSuccess?.();
    } catch (e: any) {
      setSpError(e?.message || "Failed to add playlist to queue.");
    } finally {
      setEnqueuing(null);
    }
  }, [enqueueAsync, onSuccess, roomId]);

  const handlePlaylistClick = async (id: string) => {
    const sessionToken = getAuthToken();
    setSpError(null);
    if (id !== selectedPlaylistId) {
      setSelectedPlaylistData(null);
    }
    setSelectedPlaylistId(id);
    const generation = playlistGeneration.current;
    const playlist = mySpotifyPlaylists.find(p => p.id === id) || myYoutubePlaylists.find(p => p.id === id);
    setLoadingPlaylist(true);
    try {
      if (playlist?.source === 'YOUTUBE') {
        const tracks = await youtubeApi.getPlaylistItems(id);
        if (generation === playlistGeneration.current && getAuthToken() === sessionToken) {
          setSelectedPlaylistData({ ...playlist, tracks });
        }
      } else {
        const detail = await roomsApi.getPlaylist(id);
        const resolved = detail?.playlist ?? detail;
        const base = playlist ?? {
          id: resolved?.id || id,
          name: resolved?.name || 'Playlist',
          title: resolved?.name || 'Playlist',
          coverUrl: resolved?.coverUrl,
          thumbnail: resolved?.coverUrl,
          source: 'SYNCBEATS',
          sourceType: resolved?.sourceType || (mode === 'spotify' ? 'SPOTIFY' : 'YOUTUBE'),
        };
        const tracks = playlistTracksForView(detail?.tracks || resolved?.tracks || [], base.thumbnail || base.coverUrl);
        if (generation === playlistGeneration.current && getAuthToken() === sessionToken) {
          setSelectedPlaylistData({ ...base, tracks });
        }
      }
    } catch {
      if (generation === playlistGeneration.current && getAuthToken() === sessionToken) setSpError('Failed to fetch playlist tracks.');
    } finally {
      if (generation === playlistGeneration.current && getAuthToken() === sessionToken) setLoadingPlaylist(false);
    }
  };

  const handleDeletePlaylist = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setPlaylistToDelete(id);
  };

  const confirmDeletePlaylist = async () => {
    if (!playlistToDelete || isDeletingPlaylist) return;
    setIsDeletingPlaylist(true);
    try {
      await roomsApi.deletePlaylist(playlistToDelete);
      setMySpotifyPlaylists(prev => prev.filter(p => p.id !== playlistToDelete));
      setMyYoutubePlaylists(prev => prev.filter(p => p.id !== playlistToDelete));
      if (selectedPlaylistId === playlistToDelete) {
        setSelectedPlaylistId(null);
        setSelectedPlaylistData(null);
      }
      setPlaylistToDelete(null);
    } catch (e: any) {
      setSpError(e?.message || "Failed to delete playlist.");
    } finally {
      setIsDeletingPlaylist(false);
    }
  };

  const handleUpdatePlaylist = async () => {
    if (!selectedPlaylistId || !selectedPlaylistData) return;
    setIsSavingPlaylist(true);
    try {
      const { playlist } = await roomsApi.updatePlaylist(selectedPlaylistId, {
        name: editName.trim() || undefined,
        coverUrl: editCoverUrl || undefined
      });
      // Update local state
      const updatedPlaylist = { ...selectedPlaylistData, name: playlist.name, coverUrl: playlist.coverUrl };
      setSelectedPlaylistData(updatedPlaylist);
      setMySpotifyPlaylists(prev => prev.map(p => p.id === selectedPlaylistId ? { ...p, name: playlist.name, coverUrl: playlist.coverUrl } : p));
      setMyYoutubePlaylists(prev => prev.map(p => p.id === selectedPlaylistId ? { ...p, title: playlist.name, thumbnail: playlist.coverUrl } : p));
      setIsEditingPlaylist(false);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSavingPlaylist(false);
    }
  };

  const handleCoverImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      setEditCoverUrl(base64);
    };
    reader.readAsDataURL(file);
  };

  const handleFixPlaylistMetadata = async (playlistIdToFix?: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const targetId = playlistIdToFix || selectedPlaylistId;
    if (!targetId || isFixingMetadata || !token) return;
    setIsFixingMetadata(true);
    try {
      const res = await fetch(`/api/playlists/${targetId}/enrich`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });
      const data = await res.json();
      if (res.ok && data.playlist) {
        if (selectedPlaylistId === targetId) {
          setSelectedPlaylistData(data.playlist);
        }
        setMySpotifyPlaylists(prev => prev.map(p => p.id === targetId ? { ...p, coverUrl: data.playlist.coverUrl || p.coverUrl } : p));
      }
    } catch (err) {
      console.error("Failed to fix metadata", err);
    } finally {
      setIsFixingMetadata(false);
    }
  };

  const [promptTrack, setPromptTrack] = useState<any | null>(null);

  const executeEnqueueAndPlay = async (result: any, shouldPlayNow: boolean) => {
    if (addedSongs.has(result.url)) {
      setDownloadError("Song already exists in the queue!");
      return;
    }
    setEnqueuing(result.url);
    setDownloadError(null);

    try {
      let videoId = "";
      if (result.url.startsWith("youtube:")) {
        videoId = result.url.split(":")[1];
      } else {
        videoId = result.url.split("v=")[1]?.split("&")[0] || result.url.split("youtu.be/")[1]?.split("?")[0];
      }

      if (localOnlyMode) {
        enqueueLocalTrack({
          trackUrl: videoId ? `youtube:${videoId}` : result.url,
          title: result.title,
          artist: result.channelTitle || result.artist,
          thumbnail: result.thumbnail,
        }, shouldPlayNow);
        setAddedSongs(prev => new Set(prev).add(result.url));
        onSuccess?.();
        return;
      }

      // Instantly stop the current playing song so the user doesn't hear it while waiting
      if (shouldPlayNow && isPlaying) {
        getSocket().emit("playback:pause", { roomId });
      }

      // Fast enqueue via YouTube API (~50ms)
      const res = await roomsApi.enqueueYoutube(roomId, videoId, result.title);
      setAddedSongs(prev => new Set(prev).add(result.url));

      // If user selected "Play Now", trigger immediate jump to the enqueued item
      if (shouldPlayNow && res && (res as any).item?.id) {
        getSocket().emit("playback:jumpTo", { roomId, trackId: (res as any).item.id });
      }

      // History logging removed

      onSuccess?.();
    } catch (err: any) {
      setDownloadError(err.message?.includes("RapidAPI") || err.message?.includes("FATAL")
        ? "This track is age-restricted or blocked. Try another." : err.message || "Failed to load.");
    } finally {
      setEnqueuing(null);
    }
  };

  const { dataRef } = useVisualizer();

  const handlePlay = (result: any) => {
    const activePlayback = isPlaying || (dataRef?.current?.isPlaying) || hasTrack || false;
    if (activePlayback) {
      // Prompt user with PlayOrEnqueueModal when a song is currently playing
      setPromptTrack(result);
    } else {
      executeEnqueueAndPlay(result, true);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const list = showSuggestions && ytSuggestions.length > 0 ? ytSuggestions : [...dbResults, ...ytResults];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex(prev => (prev < list.length - 1 ? prev + 1 : prev));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex(prev => (prev > 0 ? prev - 1 : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (mode === "spotify") {
        const isUrl = query.trim().startsWith("http") || query.trim().startsWith("spotify:");
        if (isUrl) {
          handleSpotifyImport(query);
        } else if (displayedSpotifyPlaylists.length > 0) {
          handlePlaylistClick(displayedSpotifyPlaylists[0].id);
        }
      } else if (showSuggestions && ytSuggestions.length > 0) {
        const s = ytSuggestions[selectedIndex];
        if (s) { setQuery(s); performSearch(s); }
      } else if (list.length > 0) {
        const r = list[selectedIndex];
        if (r && !addedSongs.has(r.url) && enqueuing !== r.url) handlePlay(r);
      } else if (query) {
        performSearch(query);
      }
    }
  };

  // NOTE: this previously ANDed in `mode === "search"`, but `mode` is only ever
  // "youtube" | "spotify" | null — so isCentered was permanently false and the
  // centered empty state never rendered.
  const isCentered = !query.trim() && !selectedPlaylistId && !isSearching && !loadingPlaylists && ytResults.length === 0 && spResults.length === 0 && dbResults.length === 0 && uploadQueue.length === 0 && displayedYoutubePlaylists.length === 0 && displayedSpotifyPlaylists.length === 0;
  const containerPadding = isSearchOnly ? "p-[2px]" : "px-5 sm:px-8 py-6";

  const getPlaceholder = () => {
    if (mode === "spotify") return "Paste a Spotify playlist link...";
    if (mode === "youtube") return "Search YouTube or paste a video/playlist link...";
    return "Search or paste a link...";
  };

  return (
    <div 
      className={`relative flex flex-col w-full h-auto ${containerPadding}`}
      style={{ maxHeight: isSearchOnly ? undefined : 'calc(100vh - 80px)' }}
    >
      <div role="group" aria-label="Music source" className="flex gap-2 mb-3">
        {(["youtube", "spotify"] as const).map(source => (
          <button
            key={source}
            type="button"
            aria-pressed={mode === source}
            disabled={importing}
            onClick={() => {
              setMode(source);
              setQuery("");
              setSelectedPlaylistId(null);
              setSelectedPlaylistData(null);
              setDownloadError(null);
              setSpError(null);
            }}
            className={`rounded-full px-3 py-1.5 text-sm transition-colors disabled:opacity-40 ${mode === source ? "bg-white/15 text-white" : "text-white/50 hover:bg-white/10 hover:text-white"}`}
          >
            {source === "youtube" ? "YouTube" : "Spotify"}
          </button>
        ))}
      </div>
      <motion.div layout transition={SPRING} className={`flex items-start gap-3 shrink-0 relative z-50 ${isSearchOnly ? "m-0 h-full" : "mb-4"}`}>
        {!isSearchOnly && (
          <button 
            type="button"
            onClick={e => { 
              e.preventDefault();
              e.stopPropagation(); 
              if (selectedPlaylistId) {
                setSelectedPlaylistId(null);
                setSelectedPlaylistData(null);
              } else {
                onBack?.();
              }
            }} 
            className="p-2 -ml-2 rounded-full hover:bg-white/10 active:bg-white/20 text-white/70 hover:text-white transition-colors shrink-0 mt-0.5 cursor-pointer touch-manipulation z-50"
            title="Back"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}
        <motion.div 
          className="flex-1 relative h-full"
        >
          <input
            name="syncbeats-search-input"
            type="search"
            inputMode="search"
            value={query}
            onChange={e => {
              activeSearch.current?.controller.abort();
              setQuery(e.target.value);
              setYtSuggestions([]);
              setSpError(null);
              setShowSuggestions(mode !== "spotify" && !!e.target.value.trim());
            }}
            onKeyDown={handleKeyDown}
            onClick={e => { e.stopPropagation(); if (mode !== "spotify") setShowSuggestions(true); }}
            onFocus={() => { if (mode !== "spotify") setShowSuggestions(true); }}
            onBlur={() => { /* don't hide immediately */ }}
            placeholder={getPlaceholder()}
            disabled={importing}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck="false"
            data-1p-ignore="true"
            data-lpignore="true"
            data-form-type="other"
            aria-autocomplete="none"
            className={`w-full h-full bg-white/10 border border-white/20 rounded-full pl-10 ${query && mode === "youtube" && query.includes("youtube.com/playlist") ? "pr-24" : query ? "pr-4" : "pr-24"} text-white text-base md:text-sm placeholder-white/40 focus:outline-none focus:bg-white/20 transition-all ${!isSearchOnly ? "py-2.5" : ""}`}
            autoFocus
          />
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/50" />

          <AnimatePresence>
            {!query && (
              <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">

                {/* YouTube: fetch my playlists, or connect if the account isn't linked */}
                {mode === "youtube" && (
                  youtubeConnected === false ? (
                    <a
                      href={youtubeApi.getConnectUrl()}
                      title="YouTube not connected — tap to connect"
                      aria-label="YouTube not connected, tap to connect"
                      className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors text-warn-400/80 hover:text-warn-300"
                    >
                      <YoutubeGlyph />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); loadYoutubePlaylists(); }}
                      onPointerDown={e => e.stopPropagation()}
                      disabled={loadingPlaylists || youtubeConnected === null}
                      title="Load my YouTube playlists"
                      aria-label="Load my YouTube playlists"
                      className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors disabled:opacity-40 text-white/50 hover:text-[#FF0000]"
                    >
                      {loadingPlaylists ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <YoutubeGlyph />}
                    </button>
                  )
                )}

                {/* Upload Button */}
                <label className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/10 cursor-pointer text-white/50 hover:text-white transition-colors" title="Upload Local File">
                  {upload.isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  <input type="file" accept="audio/*" multiple className="hidden"
                    onChange={e => {
                      const files = Array.from(e.target.files || []);
                      e.target.value = '';
                      handleUploadFiles(files);
                    }} />
                </label>
              </motion.div>
            )}

            {query && mode === "youtube" && query.trim().startsWith("http") && query.includes("youtube.com/playlist") && (
              <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center">
                <button
                  type="button"
                  onClick={() => {
                    setIsSearching(false);
                    if (!youtubeConnected) {
                      setSpError("Connect your YouTube account to import full playlists seamlessly.");
                      return;
                    }
                    handleYoutubeImport(query);
                  }}
                  className="px-3 py-1.5 bg-[#FF0000] hover:bg-[#ff3333] text-white text-[10px] font-bold rounded-full transition-all active:scale-95 flex items-center gap-1.5"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                  </svg>
                  Import Playlist
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </motion.div>

      {downloadError && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }}
          className="bg-bad-500/20 border border-bad-500/30 text-bad-200 text-xs px-3 py-2 rounded-xl mb-3 shrink-0">
          {downloadError}
        </motion.div>
      )}

      {spError && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }}
          className={cn(
            spError.includes("Connect your Spotify account") || spError.includes("Connect your YouTube account")
              ? 'bg-warn-500/20 border-warn-500/30 text-warn-200'
              : 'bg-bad-500/20 border-bad-500/30 text-bad-200',
            'border text-xs px-3 py-3 rounded-xl mb-3 shrink-0 flex flex-col gap-2'
          )}>
          <div>{spError}</div>
          {spError.includes("Connect your Spotify account") && (
            <a
              href={`${getServerUrl()}/spotify/auth?token=${token || getAuthToken()}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1DB954] text-black font-semibold text-xs hover:bg-[#1ed760] transition-colors w-fit"
            >
              Connect Spotify Account for Full Import
            </a>
          )}
          {spError.includes("Connect your YouTube account") && (
            <a
              href={youtubeApi.getConnectUrl()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FF0000] text-white font-semibold text-xs hover:bg-[#ff3333] transition-colors w-fit"
            >
              Connect YouTube Account
            </a>
          )}
          {spError === "Private playlists cannot be imported. Make it public first." && (
            <div className="w-full rounded-lg overflow-hidden border border-bad-500/30 mt-1 relative bg-black/50 aspect-video flex-shrink-0">
              <video 
                className="w-full h-full object-cover"
                autoPlay 
                loop 
                muted 
                playsInline
                src="/demo-make-public.mp4"
              />
              <div className="absolute bottom-2 left-2 pointer-events-none">
                 <span className="bg-black/60 text-white/80 text-[9px] px-2 py-1 rounded-md font-bold backdrop-blur-md">How to make public</span>
              </div>
            </div>
          )}
        </motion.div>
      )}

      <AnimatePresence>
        {importing && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="my-3 shrink-0 rounded-2xl border border-foreground/15 bg-foreground/5 p-4"
            aria-label="Playlist import"
          >
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{importStats.playlistName || 'Importing playlist'}</p>
                <p className="mt-1 truncate text-xs text-foreground/60" aria-live="polite">
                  {importStage === 'scraping' ? `Fetching ${mode === 'spotify' ? 'Spotify' : 'YouTube'} playlist…`
                    : importStage === 'indexing' ? 'Reading tracks…'
                    : importStage === 'enriching' ? 'Matching tracks…'
                    : importStage === 'downloading' ? 'Saving playlist…'
                    : 'Playlist ready'}
                </p>
                {importStats.total > 0 && <p className="mt-1 text-xs tabular-nums text-foreground/45">
                  {importStats.total}{upload.activeImport?.totalTracks ? ` / ${upload.activeImport.totalTracks}` : ''} tracks
                </p>}
              </div>
              {importStage !== 'done' && (
                <button type="button" aria-label="Cancel playlist import" onClick={() => {
                  importAbortController?.abort();
                  setImporting(false);
                  upload.setActiveImport(null);
                }} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {importStage !== 'done' && (
              <div className="mt-3 flex items-center gap-3">
                <div role="progressbar" aria-label="Playlist import progress" aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={importStage === 'scraping' || importStage === 'indexing' ? undefined : Math.round(importProgress)}
                  className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/10">
                  <div className={`h-full rounded-full bg-foreground/70 transition-[width] duration-300 ${importStage === 'scraping' || importStage === 'indexing' ? 'w-1/3 motion-safe:animate-pulse' : ''}`}
                    style={importStage === 'scraping' || importStage === 'indexing' ? undefined : { width: `${Math.min(100, Math.max(0, importProgress))}%` }} />
                </div>
                {importStage !== 'scraping' && importStage !== 'indexing' && <span className="text-xs tabular-nums text-foreground/60">{Math.round(importProgress)}%</span>}
              </div>
            )}
            {importStage === 'done' && (
              <div className="mt-3 flex items-center gap-2">
                <button type="button" onClick={async () => {
                  if (importStats.playlistId) { handlePlaylistClick(importStats.playlistId); setImporting(false); }
                }} className="flex h-9 items-center gap-2 rounded-xl bg-foreground/10 px-3 text-xs font-medium text-foreground hover:bg-foreground/20">
                  <Play className="h-3.5 w-3.5 fill-current" /> Play all
                </button>
                <button type="button" onClick={() => setImporting(false)} className="h-9 rounded-xl px-3 text-xs text-foreground/60 hover:bg-foreground/5">Dismiss</button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {!isCentered && (
          <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 15 }}
            transition={{ ...SPRING, opacity: { duration: 0.2 } }}
            ref={scrollRef}
            className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-2 space-y-2 -mx-2 px-2 flex flex-col pointer-events-auto scroll-smooth"
            data-lenis-prevent="true"
            onPointerDownCapture={e => e.stopPropagation()}
            onWheelCapture={e => e.stopPropagation()}
            onTouchStartCapture={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}>

            {spError && (
              <AppFeedback message={spError} severity="error" onDismiss={() => setSpError(null)} className="mb-2" />
            )}
            {downloadError && (
              <AppFeedback message={downloadError} severity="error" onDismiss={() => setDownloadError(null)} className="mb-2" />
            )}

            {loadingPlaylists && !selectedPlaylistId && !isSearching && !importing ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-white/30" />
              </div>
            ) : isSearching ? (
              <SearchSkeleton count={5} />
            ) : showSuggestions && ytSuggestions.length > 0 ? (
              ytSuggestions.map((s, idx) => (
                <div key={idx} onMouseDown={e => { e.preventDefault(); setQuery(s); performSearch(s); }}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`px-4 py-3 text-sm rounded-xl cursor-pointer flex items-center gap-3 transition-colors shrink-0 ${selectedIndex === idx ? "bg-white/20 text-white" : "text-white/80 hover:text-white hover:bg-white/10"}`}>

                  <Search className="w-3.5 h-3.5 text-white/40" />{s}
                </div>
              ))
            ) : (dbResults.length > 0 || ytResults.length > 0 || spResults.length > 0 || uploadQueue.length > 0 || (mode === "spotify" && (mySpotifyPlaylists.length > 0 || selectedPlaylistId)) || (mode === "youtube" && (myYoutubePlaylists.length > 0 || selectedPlaylistId))) ? (
              <>
                {uploadQueue.map(uq => (
                  <div key={uq.id} className="flex items-center gap-3 p-2 rounded-xl bg-white/5 border border-transparent shrink-0">
                    <div className="w-20 h-14 bg-white/10 rounded-lg flex items-center justify-center shrink-0">
                      <Upload className="w-6 h-6 text-white/50" />
                    </div>
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="text-white text-sm font-bold truncate">{uq.name}</div>
                      <div className="text-white/50 text-[10px] truncate">Local Upload</div>
                    </div>
                    <div className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/10 text-white">
                      {uq.status === "uploading" ? <Loader2 className="w-4 h-4 animate-spin" /> : uq.status === "done" ? <CheckCircle2 className="w-5 h-5 text-ok-500" /> : uq.status === "error" ? <AlertCircle className="w-5 h-5 text-bad-500" /> : <Loader2 className="w-4 h-4 animate-spin opacity-50" />}
                    </div>
                  </div>
                ))}

                {/* Spotify Results */}
                {!selectedPlaylistId && spResults.map((r) => (
                  <div key={r.id}
                    className="flex items-center gap-3 p-2 rounded-xl bg-white/5 border border-transparent hover:bg-white/10 transition-all duration-300 group shrink-0">
                    <img src={r.coverUrl || "/icon-192.png"} loading="eager" decoding="sync" className="w-14 h-14 object-cover rounded-lg bg-black/50 shrink-0" />
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="text-white text-sm font-bold truncate flex items-center gap-2">
                        {r.name}
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="#1DB954" className="shrink-0"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.371-.721.49-1.101.241-3.021-1.858-6.832-2.278-11.322-1.237-.418.092-.851-.179-.942-.601-.09-.421.18-.85.6-.942 4.909-1.121 9.121-.632 12.511 1.43.38.249.5.731.254 1.109zm1.47-3.27c-.301.459-.939.6-1.399.301-3.459-2.127-8.73-2.74-12.81-1.5-.521.157-1.07-.14-1.23-.66-.156-.52.14-1.07.661-1.23 4.669-1.42 10.47-.731 14.419 1.71.461.3.601.94.359 1.379zm.12-3.39C15.241 8.57 8.851 8.37 5.141 9.49c-.62.18-1.27-.17-1.451-.79-.179-.619.17-1.27.791-1.449 4.279-1.291 11.39-1.041 15.88 1.66.54.329.711 1.03.381 1.57-.33.53-1.03.7-1.569.37z" /></svg>
                      </div>
                      <div className="text-white/50 text-[10px] truncate">{r.trackCount} Tracks • {r.owner}</div>
                    </div>
                    <button
                      onClick={() => handleSpotifySearchEnqueue(`https://open.spotify.com/playlist/${r.id}`)}
                      disabled={importAsync.isPending || enqueuing === r.id}
                      className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/10 hover:bg-[#1DB954] text-white active:scale-90 transition-all disabled:opacity-50 disabled:cursor-wait"
                    >
                      {(importAsync.isPending || enqueuing === r.id) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-5 h-5" />}
                    </button>
                  </div>
                ))}

                {/* My Spotify Playlists */}
                {mode === "spotify" && displayedSpotifyPlaylists.map((r) => {
                  const isThisPlaylistImporting = !!(
                    !importing && upload.activeImport?.isImporting && (
                      upload.activeImport?.playlistId === r.id ||
                      upload.activeImport?.playlistName?.toLowerCase() === r.name?.toLowerCase()
                    )
                  );

                  return (
                    <div key={r.id}
                      onClick={() => handlePlaylistClick(r.id)}
                      className={cn('flex', 'items-center', 'gap-3', 'p-2', 'rounded-xl', 'relative', 'overflow-hidden',
                        isThisPlaylistImporting 
                          ? 'bg-foreground/10 border border-foreground/20 shadow-md' 
                          : 'bg-white/5 border border-transparent hover:bg-white/10',
                        'transition-all', 'duration-300', 'group', 'shrink-0', 'cursor-pointer')}
                    >
                      {/* Background Fill Progress Bar */}
                      {isThisPlaylistImporting && (
                        <motion.div
                          className="absolute inset-y-0 left-0 bg-foreground/10 z-0 pointer-events-none border-r border-foreground/30"
                          initial={{ width: "0%" }}
                          animate={{ width: `${upload.activeImport?.progress ?? 0}%` }}
                          transition={{ duration: 0.4, ease: "easeOut" }}
                        >
                          <div className="absolute top-0 right-0 w-2 h-full bg-white/80 shadow-[0_0_8px_rgba(255,255,255,0.8)] opacity-90" />
                        </motion.div>
                      )}

                      {r.coverUrl ? (
                        <img src={r.coverUrl} loading="eager" decoding="sync" className="w-14 h-14 object-cover rounded-lg bg-black/50 shrink-0 relative z-10" />
                      ) : (
                        <div className="w-14 h-14 rounded-lg bg-black/50 shrink-0 flex items-center justify-center relative z-10">
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="#1DB954"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.371-.721.49-1.101.241-3.021-1.858-6.832-2.278-11.322-1.237-.418.092-.851-.179-.942-.601-.09-.421.18-.85.6-.942 4.909-1.121 9.121-.632 12.511 1.43.38.249.5.731.254 1.109zm1.47-3.27c-.301.459-.939.6-1.399.301-3.459-2.127-8.73-2.74-12.81-1.5-.521.157-1.07-.14-1.23-.66-.156-.52.14-1.07.661-1.23 4.669-1.42 10.47-.731 14.419 1.71.461.3.601.94.359 1.379zm.12-3.39C15.241 8.57 8.851 8.37 5.141 9.49c-.62.18-1.27-.17-1.451-.79-.179-.619.17-1.27.791-1.449 4.279-1.291 11.39-1.041 15.88 1.66.54.329.711 1.03.381 1.57-.33.53-1.03.7-1.569.37z" /></svg>
                        </div>
                      )}
                      <div className="space-y-1 min-w-0 flex-1 relative z-10">
                        <div className="text-white text-sm font-bold truncate flex items-center gap-2">
                          {r.name}
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="#1DB954" className="shrink-0"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.371-.721.49-1.101.241-3.021-1.858-6.832-2.278-11.322-1.237-.418.092-.851-.179-.942-.601-.09-.421.18-.85.6-.942 4.909-1.121 9.121-.632 12.511 1.43.38.249.5.731.254 1.109zm1.47-3.27c-.301.459-.939.6-1.399.301-3.459-2.127-8.73-2.74-12.81-1.5-.521.157-1.07-.14-1.23-.66-.156-.52.14-1.07.661-1.23 4.669-1.42 10.47-.731 14.419 1.71.461.3.601.94.359 1.379zm.12-3.39C15.241 8.57 8.851 8.37 5.141 9.49c-.62.18-1.27-.17-1.451-.79-.179-.619.17-1.27.791-1.449 4.279-1.291 11.39-1.041 15.88 1.66.54.329.711 1.03.381 1.57-.33.53-1.03.7-1.569.37z" /></svg>
                        </div>
                        <div className="text-white/50 text-[10px] truncate">{r.trackCount} Tracks • {r.owner}</div>
                        {isThisPlaylistImporting && (
                          <div className="text-foreground/75 text-xs font-semibold truncate flex items-center gap-1.5 mt-1 bg-foreground/5 border border-foreground/10 px-2 py-0.5 rounded-md w-fit max-w-full">
                            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-foreground/60" />
                            <span>Importing & Enriching ({Math.round(upload.activeImport?.progress ?? 0)}%)</span>
                          </div>
                        )}
                        {(() => {
                          const term = query.trim().toLowerCase();
                          if (!term) return null;
                          const matchedTracks = r.tracks?.filter((t: any) => t.song?.title?.toLowerCase().includes(term) || t.song?.artist?.toLowerCase().includes(term)) || [];
                          if (matchedTracks.length === 0) return null;
                          const firstSong = matchedTracks[0].song;
                          return (
                            /* Query-match highlight, not a success state — so
                               the live accent rather than `ok`. Green read as
                               "this worked" when it means "this is what you
                               searched for". */
                            <div
                              className="text-xs font-semibold truncate flex items-center gap-1.5 mt-1 border border-(--accent-border) px-2 py-0.5 rounded-md w-fit max-w-full"
                              style={{ color: "var(--accent-color)", background: "var(--accent-glow)" }}
                            >
                              <Music className="w-3 h-3 shrink-0 opacity-90" />
                              <span className="truncate">
                                Contains <span className="text-white font-bold">{firstSong?.title}</span>
                                {firstSong?.artist ? ` • ${firstSong.artist}` : ""}
                                {matchedTracks.length > 1 ? ` (+${matchedTracks.length - 1} more)` : ""}
                              </span>
                            </div>
                          );
                        })()}
                      </div>

                      <button onClick={(e) => handleFixPlaylistMetadata(r.id, e)}
                        disabled={isFixingMetadata}
                        className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-ok-500/10 hover:bg-ok-500/20 text-ok-400 border border-ok-500/20 active:scale-90 transition-all hidden group-hover:flex relative z-10"
                        title="Fix & refetch missing artwork and metadata">
                        <Sparkles className={cn('w-4', 'h-4', isFixingMetadata && 'animate-spin')} />
                      </button>

                      <button onClick={(e) => { e.stopPropagation(); handleDeletePlaylist(r.id, e); }}
                        className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/5 hover:bg-bad-500/20 text-white/50 hover:text-bad-400 active:scale-90 transition-all sm:hidden group-hover:flex relative z-10">
                        <Trash2 className="w-4 h-4" />
                      </button>

                      <button onClick={(e) => { e.stopPropagation(); handleSpotifyEnqueue(r.id); }}
                        disabled={enqueuing === r.id}
                        className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/10 hover:bg-[#1DB954] text-white active:scale-90 transition-all relative z-10 disabled:opacity-50 disabled:cursor-wait">
                        {enqueuing === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-5 h-5 ml-0.5" />}
                      </button>
                    </div>
                  );
                })}

                {/* My YouTube Playlists */}
                {mode === "youtube" && displayedYoutubePlaylists.map((r) => {
                  const isThisPlaylistImporting = !!(
                    !importing && upload.activeImport?.isImporting && (
                      upload.activeImport?.playlistId === r.id ||
                      upload.activeImport?.playlistName?.toLowerCase() === r.title?.toLowerCase()
                    )
                  );

                  return (
                    <div key={r.id}
                      onClick={() => handlePlaylistClick(r.id)}
                      className={cn('flex', 'items-center', 'gap-3', 'p-2', 'rounded-xl', 'relative', 'overflow-hidden',
                        isThisPlaylistImporting 
                          ? 'bg-foreground/10 border border-foreground/20 shadow-md' 
                          : 'bg-white/5 border border-transparent hover:bg-white/10',
                        'transition-all', 'duration-300', 'group', 'shrink-0', 'cursor-pointer')}
                    >
                      {/* Background Fill Progress Bar */}
                      {isThisPlaylistImporting && (
                        <motion.div
                          className="absolute inset-y-0 left-0 bg-foreground/10 z-0 pointer-events-none border-r border-foreground/30"
                          initial={{ width: "0%" }}
                          animate={{ width: `${upload.activeImport?.progress ?? 0}%` }}
                          transition={{ duration: 0.4, ease: "easeOut" }}
                        >
                          <div className="absolute top-0 right-0 w-2 h-full bg-white/80 shadow-[0_0_8px_rgba(255,255,255,0.8)] opacity-90" />
                        </motion.div>
                      )}

                      {r.thumbnail ? (
                        <img src={r.thumbnail} loading="eager" decoding="sync" className="w-14 h-14 object-cover rounded-lg bg-black/50 shrink-0 relative z-10" />
                      ) : (
                        <div className="w-14 h-14 rounded-lg bg-black/50 shrink-0 flex items-center justify-center relative z-10">
                          <Play className="w-6 h-6 text-[#FF0000] fill-current" />
                        </div>
                      )}
                      <div className="space-y-1 min-w-0 flex-1 relative z-10">
                        <div className="text-white text-sm font-bold truncate flex items-center gap-2">
                          {r.title || r.name}
                          <Play className="w-3.5 h-3.5 text-[#FF0000] shrink-0 fill-current" />
                        </div>
                        <div className="text-white/50 text-[10px] truncate">{r.itemCount} Tracks • SyncBeats</div>
                      </div>

                      <button onClick={(e) => { e.stopPropagation(); handleDeletePlaylist(r.id, e); }}
                        className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/5 hover:bg-bad-500/20 text-white/50 hover:text-bad-400 active:scale-90 transition-all sm:hidden group-hover:flex relative z-10">
                        <Trash2 className="w-4 h-4" />
                      </button>

                      <button onClick={(e) => { e.stopPropagation(); handleSpotifyEnqueue(r.id, "youtube"); }}
                        disabled={enqueuing === r.id}
                        className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/10 hover:bg-[#FF0000] text-white active:scale-90 transition-all relative z-10 disabled:opacity-50 disabled:cursor-wait">
                        {enqueuing === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-5 h-5 ml-0.5" />}
                      </button>
                    </div>
                  );
                })}

                {/* Playlist Info Drill-down View */}
                {(mode === "spotify" || mode === "youtube") && selectedPlaylistId && (
                  <div className="flex flex-col gap-2">
                    <div className="sticky top-0 z-30 bg-black/95 backdrop-blur-xl pb-3 pt-2 -mx-2 px-2 w-[calc(100%+16px)] border-b border-white/5">
                      <button
                        type="button"
                        onClick={e => { 
                          e.preventDefault();
                          e.stopPropagation(); 
                          setSelectedPlaylistId(null); 
                          setSelectedPlaylistData(null); 
                        }}
                        className="flex items-center gap-2 text-white/80 hover:text-white active:text-white transition-colors py-1 text-sm font-semibold cursor-pointer touch-manipulation"
                      >
                        <ChevronLeft className="w-5 h-5" /> Back to Playlists
                      </button>
                    </div>

                    {loadingPlaylist && !selectedPlaylistData && (
                      <div className="flex items-center justify-center py-12">
                        <Loader2 className="w-8 h-8 animate-spin text-white/30" />
                      </div>
                    )}

                    {!loadingPlaylist && !selectedPlaylistData && (
                      <div className="flex items-center justify-center py-12 text-xs text-white/50">
                        Could not load playlist songs.
                      </div>
                    )}

                    {selectedPlaylistData && (
                      <>
                        <div className="flex items-end gap-4 p-4 bg-white/5 rounded-2xl relative">
                          {isEditingPlaylist ? (
                            <label className="relative w-24 h-24 rounded-xl shadow-xl shrink-0 bg-black/50 flex items-center justify-center cursor-pointer group overflow-hidden border border-white/10 hover:border-white/30 transition-colors">
                              <img src={editCoverUrl || "/icon-192.png"} loading="eager" decoding="sync" className="absolute inset-0 w-full h-full object-cover opacity-50 group-hover:opacity-30 transition-opacity" />
                              <Camera className="w-8 h-8 text-white relative z-10 drop-shadow-md" />
                              <input type="file" accept="image/*" className="hidden" onChange={handleCoverImageUpload} />
                            </label>
                          ) : (
                            (selectedPlaylistData.coverUrl || selectedPlaylistData.thumbnail) ? (
                              <img src={selectedPlaylistData.coverUrl || selectedPlaylistData.thumbnail} loading="eager" decoding="sync" className="w-24 h-24 object-cover rounded-xl shadow-xl shrink-0" />
                            ) : (
                              <div className="w-24 h-24 rounded-xl shadow-xl shrink-0 bg-black/50 flex items-center justify-center">
                                {mode === "spotify" ? (
                                  <svg width="40" height="40" viewBox="0 0 24 24" fill="#1DB954"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.371-.721.49-1.101.241-3.021-1.858-6.832-2.278-11.322-1.237-.418.092-.851-.179-.942-.601-.09-.421.18-.85.6-.942 4.909-1.121 9.121-.632 12.511 1.43.38.249.5.731.254 1.109zm1.47-3.27c-.301.459-.939.6-1.399.301-3.459-2.127-8.73-2.74-12.81-1.5-.521.157-1.07-.14-1.23-.66-.156-.52.14-1.07.661-1.23 4.669-1.42 10.47-.731 14.419 1.71.461.3.601.94.359 1.379zm.12-3.39C15.241 8.57 8.851 8.37 5.141 9.49c-.62.18-1.27-.17-1.451-.79-.179-.619.17-1.27.791-1.449 4.279-1.291 11.39-1.041 15.88 1.66.54.329.711 1.03.381 1.57-.33.53-1.03.7-1.569.37z" /></svg>
                                ) : (
                                  <svg width="40" height="40" viewBox="0 0 24 24" fill="#FF0000"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" /></svg>
                                )}
                              </div>
                            )
                          )}
                          <div className="flex-1 min-w-0 pb-1">
                            <div className="text-white/50 text-[10px] mb-1 flex items-center justify-between">
                              <span>{mode === "youtube" ? "YouTube Playlist" : "Playlist"}</span>
                              {!isEditingPlaylist && mode === "spotify" && (
                                <button onClick={() => {
                                  setEditName(selectedPlaylistData.name);
                                  setEditCoverUrl(selectedPlaylistData.coverUrl || "");
                                  setIsEditingPlaylist(true);
                                }} className="p-1 hover:bg-white/10 rounded-full transition-colors">
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>

                            {isEditingPlaylist ? (
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="w-full bg-black/40 border border-white/20 rounded px-2 py-1 text-white text-lg font-bold mb-2 outline-none focus:border-[#1DB954]"
                                autoFocus
                              />
                            ) : (
                              <div className="text-white text-xl font-bold truncate mb-2">{selectedPlaylistData.name || selectedPlaylistData.title}</div>
                            )}

                            <div className="flex items-center gap-2">
                              {isEditingPlaylist ? (
                                <>
                                  <button onClick={handleUpdatePlaylist} disabled={isSavingPlaylist} className="h-8 px-4 bg-[#1DB954] hover:bg-[#1ed760] disabled:opacity-50 text-black text-sm font-bold rounded-full flex items-center gap-1 active:scale-95 transition-all">
                                    {isSavingPlaylist ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save
                                  </button>
                                  <button onClick={() => setIsEditingPlaylist(false)} className="h-8 px-3 bg-white/10 hover:bg-white/20 text-white text-sm font-bold rounded-full flex items-center gap-1 active:scale-95 transition-all">
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button onClick={() => {
                                  if (process.env.NODE_ENV === 'development') {
                                    console.log('Play All clicked:', { id: selectedPlaylistData.id, mode, source: mode === "youtube" ? "youtube" : undefined });
                                  }
                                  handleSpotifyEnqueue(selectedPlaylistData.id, mode === "youtube" ? "youtube" : undefined);
                                }}
                                  disabled={enqueuing === selectedPlaylistData.id}
                                  className={cn('h-8', 'px-4', mode === "youtube" ? 'bg-[#FF0000] hover:bg-[#ff3333]' : 'bg-[#1DB954] hover:bg-[#1ed760]', 'text-white', 'text-sm', 'font-bold', 'rounded-full', 'flex', 'items-center', 'gap-2', 'active:scale-95', 'transition-all', 'disabled:opacity-50')}>
                                  {enqueuing === selectedPlaylistData.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />} Play All
                                </button>
                              )}
                              {!isEditingPlaylist && mode === "spotify" && (
                                <>
                                  <button onClick={(e) => handleFixPlaylistMetadata(selectedPlaylistData.id, e)}
                                    disabled={isFixingMetadata}
                                    className="h-8 px-3 bg-ok-500/20 hover:bg-ok-500/30 border border-ok-500/30 text-ok-300 text-xs font-bold rounded-full flex items-center gap-1.5 active:scale-95 transition-all"
                                    title="Refetch missing album art, artist names, and YouTube links">
                                    <Sparkles className={cn('w-3.5', 'h-3.5', isFixingMetadata && 'animate-spin')} />
                                    <span>{isFixingMetadata ? 'Refetching...' : 'Fix Missing Info'}</span>
                                  </button>
                                  <button onClick={(e) => handleDeletePlaylist(selectedPlaylistData.id, e)}
                                    className="h-8 w-8 bg-white/10 hover:bg-bad-500/20 text-white hover:text-bad-400 rounded-full flex items-center justify-center active:scale-95 transition-all">
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1 mt-2">
                          {loadingPlaylist ? (
                            <div className="flex items-center justify-center py-12">
                              <Loader2 className="w-8 h-8 animate-spin text-white/30" />
                            </div>
                          ) : selectedPlaylistData.tracks?.map((track: any, idx: number) => {
                            const song = track.song || track;
                            const yId = song.youtubeId || song.id;
                            const yThumb = song.youtubeThumbnail || song.thumbnail;
                            if (!song || (!song.title && !yId)) return null;

                            // Map to expected ytResults format for handlePlay
                            const mappedSong = {
                              url: `https://youtube.com/watch?v=${yId}`,
                              title: song.title,
                              thumbnail: yThumb,
                              uploaderName: song.artist,
                              duration: song.duration || 0
                            };
                            const isAdded = addedSongs.has(mappedSong.url);
                            const isMatch = !!(query.trim() && (song.title?.toLowerCase().includes(query.trim().toLowerCase()) || song.artist?.toLowerCase().includes(query.trim().toLowerCase())));

                            return (
                              <div key={`${track.id || yId}-${idx}`}
                                className={cn('flex', 'items-center', 'gap-3', 'p-2', 'rounded-xl', 'transition-all', 'duration-300', 'group', 'shrink-0', 'animate-in', 'fade-in', 'slide-in-from-bottom-2',
                                  // `isAdded` keeps `ok` — already-in-queue is a
                                  // real success state. `isMatch` moves to the
                                  // accent: it marks what you searched for, and
                                  // the two must not look like the same thing.
                                  isAdded ? 'bg-ok-500/20 border border-ok-500/30' : (isMatch ? 'bg-(--accent-glow) border border-(--accent-border) shadow-[0_0_15px_var(--accent-glow)]' : 'bg-white/5 border border-transparent hover:bg-white/10')
                                )}
                                style={{ animationFillMode: 'both', animationDelay: `${Math.min(idx * 30, 500)}ms` }}
                              >
                                <img src={yThumb} loading="eager" decoding="sync" className="w-12 h-10 object-cover rounded-lg bg-black/50 shrink-0" />
                                <div className="space-y-1 min-w-0 flex-1 pl-1">
                                  <div className="text-white text-sm font-medium truncate flex items-center gap-2">
                                    {song.title}
                                    {isMatch && (
                                      <span
                                        className="text-[9px] border border-(--accent-border) px-1.5 py-0.5 rounded font-bold shrink-0"
                                        style={{ color: "var(--accent-color)", background: "var(--accent-glow)" }}
                                      >
                                        Matches search
                                      </span>
                                    )}

                                  </div>
                                  <div className="text-white/50 text-[10px] truncate">{song.artist}</div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button onClick={() => !isAdded && handlePlay(mappedSong)} disabled={enqueuing === mappedSong.url || isAdded}
                                    className={cn('w-8', 'h-8', 'flex', 'items-center', 'justify-center', 'rounded-full', 'transition-all',
                                      isAdded ? 'bg-ok-500 text-white' : 'bg-white/10 hover:bg-[#FF0000] text-white active:scale-90'
                                    )}>
                                    {enqueuing === mappedSong.url ? <Loader2 className="w-3 h-3 animate-spin" />
                                      : isAdded ? <CheckCircle2 className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                                  </button>
                                  {user && (
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setTrackForPlaylistAdd({
                                          id: yId,
                                          title: song.title,
                                          artist: song.artist,
                                          thumbnail: yThumb,
                                        });
                                      }}
                                      className="w-8 h-8 flex items-center justify-center rounded-full transition-all bg-transparent hover:bg-white/10 text-white/50 hover:text-white active:scale-90"
                                      title="Add to YouTube Playlist"
                                    >
                                      <MoreHorizontal className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Local DB Songs (from Spotify library) */}
                {!selectedPlaylistId && dbResults.length > 0 && (
                  <>
                    <div className="text-[10px] text-white/40 font-bold px-2 mb-1.5 mt-2">Saved songs</div>
                    {dbResults.map((r, idx) => {
                      const isAdded = addedSongs.has(r.url);
                      return (
                        <div key={`db-${r.url}-${idx}`} onMouseEnter={() => setSelectedIndex(idx)}
                          className={`flex items-center gap-3 p-2 rounded-xl transition-all duration-300 group shrink-0 ${isAdded ? "bg-ok-500/20 border border-ok-500/30" : selectedIndex === idx ? "bg-white/15 border border-white/20" : "bg-white/5 border border-transparent hover:bg-white/10"}`}>
                          <div className="relative">
                            <img src={r.thumbnail || "/icon-192.png"} loading="eager" decoding="sync" className="w-20 h-14 object-cover rounded-lg bg-black/50 shrink-0" />
                            <div className="absolute -bottom-1 -right-1 bg-black/80 p-0.5 rounded-full border border-white/10 shadow-md">
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="#1DB954"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.371-.721.49-1.101.241-3.021-1.858-6.832-2.278-11.322-1.237-.418.092-.851-.179-.942-.601-.09-.421.18-.85.6-.942 4.909-1.121 9.121-.632 12.511 1.43.38.249.5.731.254 1.109zm1.47-3.27c-.301.459-.939.6-1.399.301-3.459-2.127-8.73-2.74-12.81-1.5-.521.157-1.07-.14-1.23-.66-.156-.52.14-1.07.661-1.23 4.669-1.42 10.47-.731 14.419 1.71.461.3.601.94.359 1.379zm.12-3.39C15.241 8.57 8.851 8.37 5.141 9.49c-.62.18-1.27-.17-1.451-.79-.179-.619.17-1.27.791-1.449 4.279-1.291 11.39-1.041 15.88 1.66.54.329.711 1.03.381 1.57-.33.53-1.03.7-1.569.37z" /></svg>
                            </div>
                          </div>
                          <div className="space-y-1 min-w-0 flex-1 pl-1">
                            <div className="text-white text-sm font-bold truncate">{r.title}</div>
                            <div className="text-white/50 text-[10px] truncate">{r.uploaderName}</div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button onClick={() => !isAdded && handlePlay(r)} disabled={enqueuing === r.url || isAdded}
                              className={`w-10 h-10 flex items-center justify-center rounded-full transition-all ${isAdded ? "bg-ok-500 text-white" : "bg-white/10 hover:bg-[#1DB954] text-black hover:text-white active:scale-90"}`}>
                              {enqueuing === r.url ? <Loader2 className="w-4 h-4 animate-spin" />
                                : isAdded ? <CheckCircle2 className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                            </button>
                            {user && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  let vId = "";
                                  if (r.url.startsWith("youtube:")) vId = r.url.split(":")[1];
                                  else vId = r.url.split("v=")[1]?.split("&")[0] || r.url.split("youtu.be/")[1]?.split("?")[0];

                                  setTrackForPlaylistAdd({
                                    id: vId,
                                    title: r.title,
                                    artist: r.uploaderName,
                                    thumbnail: r.thumbnail,
                                  });
                                }}
                                className="w-10 h-10 flex items-center justify-center rounded-full transition-all bg-transparent hover:bg-white/10 text-white/50 hover:text-white active:scale-90"
                                title="Add to YouTube Playlist"
                              >
                                <MoreHorizontal className="w-5 h-5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    <div className="border-b border-white/10 my-3" />
                  </>
                )}

                {/* YouTube Results */}
                {!selectedPlaylistId && ytResults.map((r, idx) => {
                  const isAdded = addedSongs.has(r.url);
                  return (
                    <div key={r.url}
                      onMouseEnter={() => setSelectedIndex(dbResults.length + idx)}
                      className={`flex items-center gap-3 p-2 rounded-xl transition-all duration-300 group shrink-0 ${isAdded ? "bg-ok-500/20 border border-ok-500/30" : selectedIndex === dbResults.length + idx ? "bg-white/15 border border-white/20" : "bg-white/5 border border-transparent hover:bg-white/10"}`}>
                      <div className="relative">
                        <img src={r.thumbnail} loading="eager" decoding="sync" className="w-20 h-14 object-cover rounded-lg bg-black/50 shrink-0" />
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="#FF0000" className="absolute -bottom-1 -right-1 drop-shadow-md"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" /></svg>
                      </div>
                      <div className="space-y-1 min-w-0 flex-1 pl-1">
                        <div className="text-white text-sm font-bold truncate">{r.title}</div>
                        <div className="text-white/50 text-[10px] truncate">{r.uploaderName}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => !isAdded && handlePlay(r)} disabled={enqueuing === r.url || isAdded}
                          className={`w-10 h-10 flex items-center justify-center rounded-full transition-all ${isAdded ? "bg-ok-500 text-white" : "bg-white/10 hover:bg-[#FF0000] text-white active:scale-90"}`}>
                          {enqueuing === r.url ? <Loader2 className="w-4 h-4 animate-spin" />
                            : isAdded ? <CheckCircle2 className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                        </button>
                        {user && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              let vId = "";
                              if (r.url.startsWith("youtube:")) vId = r.url.split(":")[1];
                              else vId = r.url.split("v=")[1]?.split("&")[0] || r.url.split("youtu.be/")[1]?.split("?")[0];

                              setTrackForPlaylistAdd({
                                id: vId,
                                title: r.title,
                                artist: r.uploaderName,
                                thumbnail: r.thumbnail,
                              });
                            }}
                            className="w-10 h-10 flex items-center justify-center rounded-full transition-all bg-transparent hover:bg-white/10 text-white/50 hover:text-white active:scale-90"
                            title="Add to YouTube Playlist"
                          >
                            <MoreHorizontal className="w-5 h-5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            ) : !query.trim() && mode !== "spotify" ? (
              <div className="space-y-6 mt-4">
                {mode === "youtube" && youtubeConnected === null && myYoutubePlaylists.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-12">
                    <Loader2 className="w-8 h-8 animate-spin text-white/30" />
                    <p className="mt-4 text-xs text-white/50">Checking connection...</p>
                  </div>
                )}

                {mode === "youtube" && youtubeConnected === false && myYoutubePlaylists.length === 0 && (
                  <div className="flex flex-col items-center justify-center text-center py-12 px-4 bg-white/5 rounded-2xl border border-white/10">
                    <div className="w-16 h-16 bg-[#FF0000]/10 rounded-full flex items-center justify-center mb-4">
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="#FF0000"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" /></svg>
                    </div>
                    <h3 className="text-white text-lg font-bold mb-2">Connect YouTube</h3>
                    <p className="text-white/50 text-sm mb-6 max-w-xs">Connect your YouTube account to seamlessly browse and import your saved playlists directly into SyncBeats.</p>
                    <a href={youtubeApi.getConnectUrl()} className="px-6 py-3 bg-[#FF0000] hover:bg-[#ff3333] text-white font-bold rounded-full transition-all active:scale-95">
                      Connect Account
                    </a>
                  </div>
                )}

                {/* Empty State when Connected but no Playlists */}
                {mode === "youtube" && youtubeConnected === true && myYoutubePlaylists.length === 0 && !loadingPlaylists && (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <div className="w-12 h-12 bg-white/5 rounded-full flex items-center justify-center mb-4">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" className="text-white/30"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" /></svg>
                    </div>
                    <div className="text-white/50 text-sm">
                      {ytFetched
                        ? "No playlists found in your YouTube library."
                        : "Tap the YouTube icon in the search bar to load your playlists."}
                    </div>
                  </div>
                )}

                {/* Recent sections removed in favor of playlists */}
              </div>
            ) : query && mode !== "spotify" ? <div className="text-center text-white/40 text-sm mt-10">Press Enter to search</div> : null}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {playlistToDelete && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={(e) => { e.stopPropagation(); if (!isDeletingPlaylist) setPlaylistToDelete(null); }}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 10 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-[#1A1A1A] border border-white/10 rounded-2xl p-6 max-w-sm w-full shadow-2xl flex flex-col items-center text-center gap-4"
            >
              <div className="w-12 h-12 rounded-full bg-bad-500/20 flex items-center justify-center text-bad-400 mb-2">
                {isDeletingPlaylist ? <Loader2 className="w-6 h-6 animate-spin text-bad-400" /> : <Trash2 className="w-6 h-6" />}
              </div>
              <h3 className="text-white font-bold text-lg">
                {isDeletingPlaylist ? "Deleting Playlist..." : "Delete Playlist?"}
              </h3>
              <p className="text-white/60 text-sm">
                {isDeletingPlaylist ? "Removing playlist catalog and cached tracks..." : "Are you sure you want to delete this playlist entirely? This action cannot be undone."}
              </p>

              <div className="flex items-center gap-3 w-full mt-2">
                <button
                  onClick={() => !isDeletingPlaylist && setPlaylistToDelete(null)}
                  disabled={isDeletingPlaylist}
                  className="flex-1 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDeletePlaylist}
                  disabled={isDeletingPlaylist}
                  className="flex-1 py-2.5 rounded-xl bg-bad-500 hover:bg-bad-600 text-white font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-75 disabled:cursor-not-allowed"
                >
                  {isDeletingPlaylist ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <span>Delete</span>
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Instant Play or Add to Queue Prompt Modal */}
      <PlayOrEnqueueModal
        isOpen={!!promptTrack}
        track={promptTrack}
        onPlayNow={() => {
          if (promptTrack) executeEnqueueAndPlay(promptTrack, true);
        }}
        onAddToQueue={() => {
          if (promptTrack) executeEnqueueAndPlay(promptTrack, false);
        }}
        onClose={() => setPromptTrack(null)}
      />

      {/* Add To Playlist Modal */}
      <AddToPlaylistModal
        isOpen={!!trackForPlaylistAdd}
        track={trackForPlaylistAdd}
        playlists={myYoutubePlaylists}
        onAdd={async (playlistId, videoId) => {
          const playlist = myYoutubePlaylists.find(item => item.id === playlistId);
          if (playlist?.source === 'YOUTUBE') await youtubeApi.addToPlaylist(playlistId, videoId);
          else await accountPlaylistsApi.addTrack(playlistId, {
            youtubeId: videoId, title: trackForPlaylistAdd?.title || 'Untitled track',
            artist: trackForPlaylistAdd?.artist, thumbnail: trackForPlaylistAdd?.thumbnail,
          });
        }}
        onClose={() => setTrackForPlaylistAdd(null)}
      />
    </div>
  );
}
