// 曲库 store：曲目列表、扫描状态、搜索条件、扫描目录。
// 把原 App.tsx 中曲库/扫描相关的 useState 与处理函数集中到这里；
// IPC 仍由 services/ 独占，store 只做状态编排。
import { create } from "zustand";
import { open } from "@tauri-apps/plugin-dialog";
import {
  getAllTracks,
  type TrackRow,
} from "../services/dbService";
import {
  scanLibrary,
  getLastScanDir,
  type ScanProgress,
} from "../services/metadataService";
import { useSettingsStore } from "./settingsStore";

interface LibraryState {
  tracks: TrackRow[];
  query: string;
  searchResults: TrackRow[] | null;
  scanDir: string | null;
  scanProgress: ScanProgress | null;
  scanning: boolean;

  setQuery: (q: string) => void;
  setSearchResults: (r: TrackRow[] | null) => void;
  setScanDir: (d: string | null) => void;
  init: () => Promise<void>;
  refreshTracks: () => Promise<void>;
  pickDir: () => Promise<void>;
  startScan: () => Promise<void>;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  tracks: [],
  query: "",
  searchResults: null,
  scanDir: null,
  scanProgress: null,
  scanning: false,

  setQuery: (query) => set({ query }),
  setSearchResults: (searchResults) => set({ searchResults }),
  setScanDir: (scanDir) => set({ scanDir }),

  init: async () => {
    getLastScanDir().then((d) => set({ scanDir: d })).catch(() => {});
    await get().refreshTracks();
  },

  refreshTracks: async () => {
    try {
      set({ tracks: await getAllTracks() });
    } catch {
      /* 忽略 */
    }
  },

  pickDir: async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") set({ scanDir: selected });
  },

  startScan: async () => {
    const { scanDir, scanning } = get();
    if (!scanDir || scanning) return;
    const settings = useSettingsStore.getState();
    settings.setError(null);
    set({ scanning: true });
    try {
      const result = await scanLibrary(scanDir, true, (p) => set({ scanProgress: p }));
      await get().refreshTracks();
      void result;
    } catch (e) {
      settings.setError(String(e));
    } finally {
      set({ scanning: false });
    }
  },
}));

/** 当前展示的曲目：搜索结果优先，否则全部曲库 */
export function selectDisplayTracks(s: LibraryState): TrackRow[] {
  return s.searchResults ?? s.tracks;
}
