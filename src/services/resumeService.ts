// 断点续播：把当前曲目 / 位置 / 音量 / 播放模式持久化到 settings 表。
// 设计（见《项目结构与模块设计文档》§六 settings + §八.4）：
//  - 播放中定时（约 3s）与暂停/停止/切换曲目时保存，避免频繁写库
//  - 启动时读取，恢复到「已加载 + seek 到上次位置 + 暂停态」，由用户点播放继续
import { getSetting, setSetting } from "./dbService";
import type { PlayMode } from "../stores/playerStore";

const KEY = "resume";

export interface ResumeState {
  path: string;
  position_ms: number;
  volume: number; // 0~100（UI 音量）
  mode: PlayMode;
  saved_at: number; // Unix 秒
}

export async function saveResume(s: Omit<ResumeState, "saved_at">): Promise<void> {
  try {
    const state: ResumeState = { ...s, saved_at: Math.floor(Date.now() / 1000) };
    await setSetting(KEY, JSON.stringify(state));
  } catch {
    /* 持久化失败不影响播放 */
  }
}

export async function loadResume(): Promise<ResumeState | null> {
  try {
    const raw = await getSetting(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeState;
    if (!parsed.path || typeof parsed.position_ms !== "number") return null;
    // 超过 7 天的记录不再恢复
    if (parsed.saved_at && Date.now() / 1000 - parsed.saved_at > 7 * 24 * 3600) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function clearResume(): Promise<void> {
  try {
    await setSetting(KEY, "");
  } catch {
    /* 忽略 */
  }
}
