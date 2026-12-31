// 元数据 + 封面扫描管线：读文件字节 → 【Worker 解析】 → 封面缓存 → 增量 UPSERT。
// 设计（见《项目结构与模块设计文档》§三.4 / §八.2）：
//  - CPU 密集的 music-metadata 解析放到 Web Worker，避免大曲库扫描阻塞 UI（本轮优化）
//  - Worker 只做纯解析（无 Tauri API）；文件读取/封面写入/DB 入库留在主线程
//  - 一次 parseBuffer 同时取元数据与封面（旧逻辑解析两次，现减半）
import { readFile, writeFile, mkdir, exists } from "@tauri-apps/plugin-fs";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import {
  getAllModifiedTimes,
  getSetting,
  setSetting,
  upsertTrack,
  type TrackInput,
} from "./dbService";
import type { ParseResponse } from "../workers/metadataWorker";

const AUDIO_EXTS = ["mp3", "flac", "wav", "aac", "m4a", "ogg", "opus", "wma", "aiff", "aif", "mp4", "m4b"];

export interface ScannedFileDto {
  path: string;
  modifiedTime: number;
}

export interface ScanProgress {
  phase: "listing" | "parsing" | "done";
  current: number;
  total: number;
  added: number;
  updated: number;
  skipped: number;
  failed: number;
  currentPath?: string;
}

/** 简单字符串 hash（FNV-1a 32bit），用于封面文件名 */
function hashPath(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 封面缓存目录（绝对路径） */
async function coverDir(): Promise<string> {
  const dir = await join(await appCacheDir(), "covers");
  if (!(await exists(dir))) {
    await mkdir(dir, { recursive: true });
  }
  return dir;
}

// ============ 解析 Worker 客户端（单例 + 请求/响应 map） ============

let workerRef: Worker | null = null;
let reqSeq = 0;
const pending = new Map<number, { resolve: (r: ParseResponse) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!workerRef) {
    workerRef = new Worker(new URL("../workers/metadataWorker.ts", import.meta.url), { type: "module" });
    workerRef.onmessage = (e: MessageEvent<ParseResponse>) => {
      const res = e.data;
      const p = pending.get(res.id);
      if (!p) return;
      pending.delete(res.id);
      if (res.ok) p.resolve(res);
      else p.reject(new Error(res.error ?? "metadata parse failed"));
    };
    workerRef.onerror = (e) => {
      const msg = e.message ?? "metadata worker error";
      for (const p of pending.values()) p.reject(new Error(msg));
      pending.clear();
    };
  }
  return workerRef;
}

/** 把文件字节交给 Worker 解析（transfer buffer 避免拷贝） */
function parseInWorker(path: string, bytes: Uint8Array): Promise<ParseResponse> {
  const worker = getWorker();
  const id = ++reqSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, path, bytes }, [bytes.buffer as ArrayBuffer]);
  });
}

/** 写封面缓存（主线程 IPC），返回缓存绝对路径；无封面返回 null */
async function cacheCoverData(path: string, cover: { format: string; data: Uint8Array }): Promise<string | null> {
  try {
    const dir = await coverDir();
    const ext = cover.format === "image/png" ? "png" : "jpg";
    const target = await join(dir, `${hashPath(path)}.${ext}`);
    if (!(await exists(target))) {
      await writeFile(target, cover.data);
    }
    return target;
  } catch {
    return null;
  }
}

/**
 * 扫描目录并增量入库。
 * 增量：比对 DB 中已有 path→mtime，未变则跳过（只解析 mtime 变化或新增的文件）。
 * 并发：解析在 Worker 线程，主线程只做异步 IO，UI 不再被 CPU 密集解析阻塞。
 */
export async function scanLibrary(
  dirPath: string,
  recursive: boolean,
  onProgress?: (p: ScanProgress) => void
): Promise<ScanProgress> {
  const progress: ScanProgress = {
    phase: "listing", current: 0, total: 0, added: 0,
    updated: 0, skipped: 0, failed: 0,
  };
  onProgress?.({ ...progress });

  // 1) Rust 列目录
  const files = await invoke<ScannedFileDto[]>("scan_directory", {
    path: dirPath,
    recursive,
  });
  progress.total = files.length;
  progress.phase = "parsing";
  onProgress?.({ ...progress });

  // 2) 增量比对
  const known = await getAllModifiedTimes();

  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      progress.current = i + 1;
      progress.currentPath = f.path;
      const ext = f.path.split(".").pop()?.toLowerCase() ?? "";
      if (!AUDIO_EXTS.includes(ext)) {
        progress.skipped++;
        continue;
      }
      const previous = known.get(f.path);
      if (previous !== undefined && previous === f.modifiedTime) {
        progress.skipped++;
        onProgress?.({ ...progress });
        continue;
      }

      try {
        const bytes = await readFile(f.path);
        const res = await parseInWorker(f.path, bytes);
        const track: TrackInput = {
          path: f.path,
          file_modified_time: f.modifiedTime,
          ...res.track,
        };
        if (res.cover) {
          track.cover_path = (await cacheCoverData(f.path, res.cover)) ?? undefined;
        }
        await upsertTrack(track);
        if (previous === undefined) progress.added++;
        else progress.updated++;
      } catch {
        progress.failed++;
      }
      onProgress?.({ ...progress });
    }
  } finally {
    // 扫描结束回收 Worker（下次扫描重建，避免长期驻留）
    workerRef?.terminate();
    workerRef = null;
    pending.clear();
  }

  // 记录最后一次扫描目录，供「重新扫描」使用
  await setSetting("last_scan_dir", dirPath);
  progress.phase = "done";
  onProgress?.({ ...progress });
  return progress;
}

/** 读取上次扫描目录 */
export async function getLastScanDir(): Promise<string | null> {
  return getSetting("last_scan_dir");
}
