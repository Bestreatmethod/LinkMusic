// 播放状态 store：当前曲目、队列、播放模式、上一首/下一首。
// 设计（见《项目结构与模块设计文档》§四.2）：播放模式与选曲全在前端 TS，
// Rust 只负责单轨播放 + ended 通知；store 决定下一首后回调 audio_load + audio_play。
import { create } from "zustand";
import type { TrackRow } from "../services/dbService";

export type PlayMode = "sequence" | "shuffle" | "repeat-one";

export const MODE_LABEL: Record<PlayMode, string> = {
  sequence: "顺序",
  shuffle: "随机",
  "repeat-one": "单曲循环",
};

interface PlayerState {
  queue: TrackRow[];
  currentIndex: number;
  mode: PlayMode;
  setQueue: (tracks: TrackRow[], startIndex?: number) => void;
  setMode: (mode: PlayMode) => void;
  cycleMode: () => void;
  /** 返回下一首要播放的曲目（不改变 currentIndex，由调用方在 load 成功后 sync） */
  peekNext: () => TrackRow | null;
  peekPrev: () => TrackRow | null;
  syncIndex: (index: number) => void;
}

function nextIndex(state: PlayerState, delta: 1 | -1): number {
  const n = state.queue.length;
  if (n === 0) return -1;
  if (state.mode === "shuffle" && delta === 1) {
    if (n === 1) return state.currentIndex;
    let i = state.currentIndex;
    while (i === state.currentIndex) i = Math.floor(Math.random() * n);
    return i;
  }
  // 顺序模式：尾部循环回第一首，首部回最后一首
  return (state.currentIndex + delta + n) % n;
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  queue: [],
  currentIndex: -1,
  mode: "sequence",

  setQueue: (tracks, startIndex = 0) =>
    set({ queue: tracks, currentIndex: tracks.length > 0 ? startIndex : -1 }),
  setMode: (mode) => set({ mode }),
  cycleMode: () => {
    const order: PlayMode[] = ["sequence", "shuffle", "repeat-one"];
    const cur = get().mode;
    set({ mode: order[(order.indexOf(cur) + 1) % order.length] });
  },
  peekNext: () => {
    const s = get();
    if (s.queue.length === 0) return null;
    // 单曲循环：下一首仍是当前曲目
    if (s.mode === "repeat-one" && s.currentIndex >= 0) return s.queue[s.currentIndex];
    const i = nextIndex(s, 1);
    return i >= 0 ? s.queue[i] : null;
  },
  peekPrev: () => {
    const s = get();
    if (s.queue.length === 0) return null;
    const i = nextIndex(s, -1);
    return i >= 0 ? s.queue[i] : null;
  },
  syncIndex: (index) => set({ currentIndex: index }),
}));
