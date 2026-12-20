"use client";

import { Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { drawRoomSleeve } from "./drawRoomSleeve";

export function RoomInviteSleeve({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    dialog.current?.showModal();
    const target = canvas.current;
    if (!target) return;
    let active = true;
    const invite = new URL(`/room/${encodeURIComponent(roomId)}`, window.location.origin);
    drawRoomSleeve(target, roomId, invite.href).then(
      () => { if (active) setStatus("ready"); },
      () => { if (active) setStatus("error"); },
    );
    return () => { active = false; };
  }, [roomId]);

  function saveSleeve() {
    if (!canvas.current || status !== "ready") return;
    const link = document.createElement("a");
    link.download = `syncbeats-room-${roomId}.png`;
    link.href = canvas.current.toDataURL("image/png");
    link.click();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="room-sleeve-title"
      onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dialog.current?.close();
        }
      }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[min(25rem,calc(100%-1.5rem))] max-w-none overflow-y-auto rounded-2xl border border-foreground/15 bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/65 backdrop:backdrop-blur-sm"
    >
      <div className="flex items-center justify-between gap-4 px-4 py-1.5">
        <h2 id="room-sleeve-title" className="text-sm font-semibold">Room QR code</h2>
        <button type="button" autoFocus aria-label="Close room invite" onClick={() => dialog.current?.close()} className="grid size-11 cursor-pointer place-items-center rounded-full hover:bg-foreground/10">
          <X size={19} />
        </button>
      </div>
      <canvas ref={canvas} role="img" aria-label={`Record sleeve with a QR code to join SyncBeats room ${roomId}`} hidden={status !== "ready"} className="h-auto w-full" />
      {status !== "ready" && (
        <div role="status" className="grid min-h-36 place-content-center gap-2 px-4 text-center">
          <p className="text-xl font-semibold tabular-nums">Room {roomId}</p>
          {status === "loading" ? <p>Preparing invite…</p> : <a className="underline" href={`/room/${encodeURIComponent(roomId)}`}>Open room link</a>}
        </div>
      )}
      <div className="p-3">
        <button type="button" onClick={saveSleeve} disabled={status !== "ready"} className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-50">
          <Download size={17} /> Save sleeve
        </button>
      </div>
    </dialog>
  );
}
