// 系统媒体服务层：唯一接触 media://key 事件与 media_* 命令的地方。
// 设计（见《项目结构与模块设计文档》§四.2）：UI/store 不直接碰 IPC，统一走 service。
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

export type MediaKeyAction =
  | "play"
  | "pause"
  | "stop"
  | "next"
  | "prev"
  | "play_pause"
  | "seek";

export interface MediaKeyEvent {
  action: MediaKeyAction;
  /** seek 动作时携带目标位置（毫秒） */
  position_ms?: number;
}

type MediaKeyHandler = (e: MediaKeyEvent) => void;

/**
 * 订阅 OS 媒体键事件。返回取消订阅函数。
 * Rust 的 media 模块已把插件原生事件归一化为统一的 media://key 事件。
 */
export function onMediaKey(handler: MediaKeyHandler): Promise<UnlistenFn> {
  return listen<MediaKeyEvent>("media://key", (ev) => handler(ev.payload));
}

/** 推送：把当前曲目元数据同步到 OS 媒体中心 */
export async function updateMediaMetadata(meta: {
  title: string;
  artist?: string;
  album?: string;
  duration_ms?: number;
  cover_path?: string;
}): Promise<void> {
  await invoke("media_update_metadata", {
    title: meta.title,
    artist: meta.artist ?? null,
    album: meta.album ?? null,
    durationMs: meta.duration_ms ?? 0,
    coverPath: meta.cover_path ?? null,
  });
}

/** 推送：同步播放状态到 OS 媒体中心 */
export async function setMediaStatus(
  status: "playing" | "paused" | "stopped"
): Promise<void> {
  await invoke("media_set_status", { status });
}

/** 推送：同步播放进度到 OS 媒体中心 */
export async function setMediaPosition(positionMs: number): Promise<void> {
  await invoke("media_set_position", { positionMs });
}

/** 推送：清空 OS 媒体中心元数据 */
export async function clearMedia(): Promise<void> {
  await invoke("media_clear");
}
