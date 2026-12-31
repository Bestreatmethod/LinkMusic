// 通用格式化工具（组件与 App 共用，避免重复定义）

export type PlayState = "stopped" | "paused" | "playing" | "ended";

export function fmtTime(ms: number): string {
  if (!ms || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export const STATE_LABEL: Record<PlayState, string> = {
  stopped: "已停止",
  paused: "已暂停",
  playing: "播放中",
  ended: "已结束",
};

/** 从文件路径取文件名（兼容 Windows / POSIX 分隔符） */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
