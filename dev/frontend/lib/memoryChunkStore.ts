type Callback = (error: Error | null, data?: Uint8Array) => void;
interface Range { offset?: number; length?: number; }

/** WebTorrent's store interface, backed only by memory rather than browser disk. */
export class MemoryChunkStore {
  private chunks = new Map<number, Uint8Array>();
  private closed = false;
  readonly length?: number;
  constructor(readonly chunkLength: number, options: { length?: number } = {}) {
    this.length = options.length;
  }
  put(index: number, data: Uint8Array, callback?: Callback): void {
    if (this.closed) { this.reply(callback, new Error('Audio memory store is closed')); return; }
    const constructor = data.constructor as unknown as { from(data: Uint8Array): Uint8Array };
    this.chunks.set(index, constructor.from(data));
    this.reply(callback, null);
  }
  get(index: number, options: Range | Callback, callback?: Callback): void {
    if (typeof options === 'function') { callback = options; options = {}; }
    const data = this.closed ? undefined : this.chunks.get(index);
    if (!data) { this.reply(callback, new Error('Audio piece is unavailable')); return; }
    const offset = options.offset ?? 0;
    const end = offset + (options.length ?? data.length - offset);
    if (offset < 0 || end > data.length || end < offset) {
      this.reply(callback, new Error('Invalid audio piece range')); return;
    }
    const constructor = data.constructor as unknown as { from(data: Uint8Array): Uint8Array };
    this.reply(callback, null, constructor.from(data.subarray(offset, end)));
  }
  close(callback?: Callback): void { this.closed = true; this.chunks.clear(); this.reply(callback, null); }
  destroy(callback?: Callback): void { this.close(callback); }
  private reply(callback: Callback | undefined, error: Error | null, data?: Uint8Array): void {
    if (callback) queueMicrotask(() => callback(error, data));
  }
}
