// 设置/偏好 store：音量、播放模式已由 playerStore 管理，这里放 UI 偏好与运行状态。
// 目前承载：音量（0~100）、错误提示。持久化由 resumeService 统一处理。
import { create } from "zustand";

interface SettingsState {
  volume: number;
  error: string | null;
  busy: boolean;
  setVolume: (v: number) => void;
  setError: (e: string | null) => void;
  setBusy: (b: boolean) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  volume: 80,
  error: null,
  busy: false,
  setVolume: (volume) => set({ volume }),
  setError: (error) => set({ error }),
  setBusy: (busy) => set({ busy }),
}));
