/// <reference lib="webworker" />
// 元数据解析 Worker：把 CPU 密集的 music-metadata parseBuffer 移出主线程，
// 避免大曲库扫描时 UI 卡顿。注意：Worker 内不能调用任何 Tauri API（无 window/IPC），
// 文件读取/封面写入/DB 入库全部留在主线程，这里只做纯解析。
import { parseBuffer, selectCover } from "music-metadata";

export interface ParseRequest {
  id: number;
  path: string;
  bytes: Uint8Array;
}

export interface ParsedTrack {
  title: string | undefined;
  artist: string | undefined;
  album: string | undefined;
  album_artist: string | undefined;
  genre: string | undefined;
  year: number | undefined;
  track_number: number | undefined;
  disc_number: number | undefined;
  duration_ms: number | undefined;
  sample_rate: number | undefined;
  bitrate: number | undefined;
}

export interface ParseResponse {
  id: number;
  ok: boolean;
  track?: ParsedTrack;
  cover?: { format: string; data: Uint8Array } | null;
  error?: string;
}

self.onmessage = async (e: MessageEvent<ParseRequest>) => {
  const { id, path, bytes } = e.data;
  try {
    // 一次解析同时拿元数据与封面（主线程旧逻辑解析两次，这里减半）
    const meta = await parseBuffer(bytes, path);
    const c = meta.common;
    const track: ParsedTrack = {
      title: c.title,
      artist: c.artist,
      album: c.album,
      album_artist: c.albumartist,
      genre: c.genre?.[0],
      year: c.year,
      track_number: c.track.no ?? undefined,
      disc_number: c.disk.no ?? undefined,
      duration_ms: meta.format.duration ? Math.round(meta.format.duration * 1000) : undefined,
      sample_rate: meta.format.sampleRate,
      bitrate: meta.format.bitrate ? Math.round(meta.format.bitrate) : undefined,
    };
    const pic = selectCover(c.picture);
    const cover = pic ? { format: pic.format, data: pic.data } : null;
    const transfer: Transferable[] = cover ? [cover.data.buffer as ArrayBuffer] : [];
    const res: ParseResponse = { id, ok: true, track, cover };
    (self as unknown as Worker).postMessage(res, transfer);
  } catch (err) {
    const res: ParseResponse = { id, ok: false, error: String(err) };
    (self as unknown as Worker).postMessage(res);
  }
};
