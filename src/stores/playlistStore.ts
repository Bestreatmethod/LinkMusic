// 歌单 store：歌单列表、当前选中歌单、新建名，以及歌单 CRUD。
// 含重命名（本轮新增）：dbService 早已有 renamePlaylist，这里补齐状态编排入口。
import { create } from "zustand";
import {
  getAllPlaylists,
  createPlaylist,
  deletePlaylist,
  renamePlaylist,
  getPlaylistTracks,
  addTrackToPlaylist,
  type PlaylistRow,
  type TrackRow,
} from "../services/dbService";
import { useSettingsStore } from "./settingsStore";
import { useLibraryStore } from "./libraryStore";

interface PlaylistState {
  playlists: PlaylistRow[];
  activePlaylist: number | null;
  newListName: string;

  setNewListName: (name: string) => void;
  init: () => Promise<void>;
  refresh: () => Promise<void>;
  select: (id: number | null) => Promise<void>;
  create: () => Promise<void>;
  remove: (id: number) => Promise<void>;
  rename: (id: number, name: string) => Promise<void>;
  addTrack: (trackId: number) => Promise<void>;
}

export const usePlaylistStore = create<PlaylistState>((set, get) => ({
  playlists: [],
  activePlaylist: null,
  newListName: "",

  setNewListName: (newListName) => set({ newListName }),

  init: async () => {
    try {
      set({ playlists: await getAllPlaylists() });
    } catch {
      /* 忽略 */
    }
  },

  refresh: async () => {
    try {
      set({ playlists: await getAllPlaylists() });
    } catch {
      /* 忽略 */
    }
  },

  /** 选中歌单并加载其曲目到 libraryStore.searchResults；null 表示回到全部曲目 */
  select: async (id) => {
    set({ activePlaylist: id });
    if (id == null) {
      useLibraryStore.getState().setSearchResults(null);
      return;
    }
    try {
      const tracks: TrackRow[] = await getPlaylistTracks(id);
      useLibraryStore.getState().setSearchResults(tracks);
    } catch (e) {
      useSettingsStore.getState().setError(String(e));
    }
  },

  create: async () => {
    const name = get().newListName.trim();
    if (!name) return;
    try {
      await createPlaylist(name);
      set({ newListName: "" });
      await get().refresh();
    } catch (e) {
      useSettingsStore.getState().setError(String(e));
    }
  },

  remove: async (id) => {
    try {
      await deletePlaylist(id);
      if (get().activePlaylist === id) {
        set({ activePlaylist: null });
        useLibraryStore.getState().setSearchResults(null);
      }
      await get().refresh();
    } catch (e) {
      useSettingsStore.getState().setError(String(e));
    }
  },

  /** 重命名歌单（本轮新增） */
  rename: async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await renamePlaylist(id, trimmed);
      await get().refresh();
    } catch (e) {
      useSettingsStore.getState().setError(String(e));
    }
  },

  addTrack: async (trackId) => {
    const id = get().activePlaylist;
    if (id == null) return;
    try {
      await addTrackToPlaylist(id, trackId);
    } catch (e) {
      useSettingsStore.getState().setError(String(e));
    }
  },
}));
