import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  onMediaKey,
  setMediaStatus,
  updateMediaMetadata,
} from "./services/mediaService";
import { saveResume, loadResume } from "./services/resumeService";
import { searchTracks, type TrackRow } from "./services/dbService";
import { useLibraryStore } from "./stores/libraryStore";
import { usePlaylistStore } from "./stores/playlistStore";
import { useSettingsStore } from "./stores/settingsStore";
import {
  usePlayerStore,
  type PlayMode,
} from "./stores/playerStore";
import { fmtTime, baseName, type PlayState } from "./utils/format";
import TitleBar from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import PlayBar from "./components/PlayBar";
import "./App.css";

export default function App() {
  // 播放会话状态（核心，仍在 App 层：单轨文件/时长/位置/状态）
  const [filePath, setFilePath] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("未选择文件");
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  const [state, setState] = useState<PlayState>("stopped");

  // store 状态/动作
  const volume = useSettingsStore((s) => s.volume);
  const setVolume = useSettingsStore((s) => s.setVolume);
  const setError = useSettingsStore((s) => s.setError);
  const setBusy = useSettingsStore((s) => s.setBusy);
  const query = useLibraryStore((s) => s.query);
  const setSearchResults = useLibraryStore((s) => s.setSearchResults);
  const initLibrary = useLibraryStore((s) => s.init);
  const initPlaylists = usePlaylistStore((s) => s.init);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const mode = usePlayerStore((s) => s.mode);
  const setQueue = usePlayerStore((s) => s.setQueue);
  const syncIndex = usePlayerStore((s) => s.syncIndex);
  const peekNext = usePlayerStore((s) => s.peekNext);
  const peekPrev = usePlayerStore((s) => s.peekPrev);

  // 进度条拖动：拖动中只更新 UI，松手才真正 audio_seek（避免每个 onChange 都重建 ffmpeg 进程）
  const seekingRef = useRef(false);
  const seekTimerRef = useRef<number | null>(null);
  const seekPendingRef = useRef<number | null>(null);

  // 用 ref 让事件回调总能拿到最新的处理函数（避免 useEffect([]) 闭包捕获旧状态）
  const stateRef = useRef<PlayState>(state);
  stateRef.current = state;
  const handlersRef = useRef({
    play: async () => {},
    pause: async () => {},
    stop: async () => {},
    seekTo: async (_ms: number) => {},
    playNext: async () => {},
    playPrev: async () => {},
    handleEnded: async () => {},
  });

  // 断点续播：保存最新播放快照 + 定时持久化
  const resumeRef = useRef({ path: null as string | null, positionMs: 0, volume: 80, mode: "sequence" as PlayMode });
  resumeRef.current.path = filePath;
  resumeRef.current.positionMs = positionMs;
  resumeRef.current.volume = volume;
  resumeRef.current.mode = mode as PlayMode;

  function persistResume(pathOverride?: string, posOverride?: number) {
    const r = resumeRef.current;
    const path = pathOverride ?? r.path;
    if (!path) return;
    void saveResume({
      path,
      position_ms: posOverride ?? r.positionMs,
      volume: r.volume,
      mode: r.mode,
    });
  }

  useEffect(() => {
    const unlisteners: UnlistenFn[] = [];
    let cancelled = false;

    const register = async () => {
      const H = () => handlersRef.current;
      const onPos = await listen<{ position_ms: number }>("audio://position", (e) => {
        // 拖动进度条期间忽略 Rust 上报的位置，避免覆盖用户正在拖的 UI 位置
        if (!seekingRef.current) setPositionMs(e.payload.position_ms);
      });
      const onState = await listen<{ state: PlayState }>("audio://state-changed", (e) => {
        setState(e.payload.state);
        // 曲终：由前端决定下一首（Rust 只发 ended）
        if (e.payload.state === "ended") H().handleEnded();
      });
      const onErr = await listen<{ code: number; message: string }>("audio://error", (e) => {
        setError(e.payload.message);
        setBusy(false);
      });
      // 系统媒体键（OS 媒体中心 / 键盘多媒体键）→ 转发到播放控制
      const onKey = await onMediaKey((e) => {
        switch (e.action) {
          case "play": H().play(); break;
          case "pause": H().pause(); break;
          case "stop": H().stop(); break;
          case "play_pause":
            if (stateRef.current === "playing") H().pause();
            else H().play();
            break;
          case "next": H().playNext(); break;
          case "prev": H().playPrev(); break;
          case "seek":
            if (typeof e.position_ms === "number") H().seekTo(e.position_ms);
            break;
        }
      });
      if (cancelled) {
        onPos(); onState(); onErr(); onKey();
      } else {
        unlisteners.push(onPos, onState, onErr, onKey);
      }
    };
    register();

    // 启动时加载曲库 + 歌单（store 内部含扫描目录/断点续播数据）
    void initLibrary();
    void initPlaylists();

    // 断点续播：加载并恢复（已加载 + seek 到上次位置 + 暂停态）
    loadResume().then(async (r) => {
      if (cancelled || !r) return;
      try {
        await invoke("audio_load", { path: r.path });
        if (r.position_ms > 0) await invoke("audio_seek", { positionMs: r.position_ms });
        await invoke("audio_set_volume", { volume: Math.min(1, Math.max(0, r.volume / 100)) });
        setFilePath(r.path);
        setFileName(baseName(r.path));
        setPositionMs(r.position_ms);
        setVolume(r.volume);
        usePlayerStore.getState().setMode(r.mode);
        if (r.position_ms > 0) {
          setError(`已恢复上次播放位置 ${fmtTime(r.position_ms)}，点击播放继续`);
        }
      } catch {
        /* 文件可能已移动/删除，忽略恢复 */
      }
    }).catch(() => {});

    // 播放中每 3s 持久化一次位置
    const saveTimer = window.setInterval(() => {
      const r = resumeRef.current;
      if (stateRef.current === "playing" && r.path) {
        void saveResume({ path: r.path, position_ms: r.positionMs, volume: r.volume, mode: r.mode });
      }
    }, 3000);

    // 关闭窗口前保存一次
    const onBeforeUnload = () => {
      const r = resumeRef.current;
      if (r.path) {
        void saveResume({ path: r.path, position_ms: r.positionMs, volume: r.volume, mode: r.mode });
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      cancelled = true;
      window.clearInterval(saveTimer);
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlisteners.forEach((u) => u());
    };
  }, []);

  // 搜索（FTS5）：输入变化时防抖更新结果，空查询回退全部曲库
  useEffect(() => {
    let alive = true;
    if (!query.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      searchTracks(query)
        .then((r) => { if (alive) setSearchResults(r); })
        .catch(() => { if (alive) setSearchResults([]); });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, setSearchResults]);

  async function playTrack(t: TrackRow) {
    setError(null);
    try {
      const res = await invoke<{ duration_ms: number }>("audio_load", { path: t.path });
      setFilePath(t.path);
      setFileName(t.title ?? baseName(t.path));
      setDurationMs(res.duration_ms ?? t.duration_ms ?? 0);
      setPositionMs(0);
      persistResume(t.path, 0);
      await invoke("audio_play");
      await setMediaStatus("playing");
      try {
        await updateMediaMetadata({
          title: t.title ?? baseName(t.path),
          artist: t.artist ?? undefined,
          album: t.album ?? undefined,
          duration_ms: res.duration_ms ?? t.duration_ms ?? 0,
          cover_path: t.cover_path ?? undefined,
        });
      } catch {
        /* 媒体中心不可用忽略 */
      }
    } catch (e) {
      setError(String(e));
    }
  }

  /** 从当前列表（搜索结果/曲库/歌单）建立队列并从第 index 首开始播放 */
  function playFromList(list: TrackRow[], index: number) {
    const t = list[index];
    if (!t) return;
    setQueue(list, index);
    syncIndex(index);
    void playTrack(t);
  }

  /** 播放队列中的第 index 首，并同步 currentIndex */
  async function playByIndex(index: number) {
    const t = queue[index];
    if (!t) return;
    const idx = queue.findIndex((x) => x.path === t.path);
    if (idx >= 0) syncIndex(idx);
    await playTrack(t);
  }

  async function playNext() {
    const t = peekNext();
    if (!t) return;
    const idx = queue.findIndex((x) => x.path === t.path);
    if (idx >= 0) syncIndex(idx);
    await playTrack(t);
  }

  async function playPrev() {
    const t = peekPrev();
    if (!t) return;
    const idx = queue.findIndex((x) => x.path === t.path);
    if (idx >= 0) syncIndex(idx);
    await playTrack(t);
  }

  /** 曲终自动续播：单曲循环→重放当前；否则→下一首；队列空→停止 */
  async function handleEnded() {
    if (mode === "repeat-one") {
      await playByIndex(currentIndex >= 0 ? currentIndex : 0);
    } else if (queue.length > 0) {
      await playNext();
    } else {
      await setMediaStatus("stopped");
    }
  }

  async function pickFile() {
    setError(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "音频文件", extensions: ["mp3", "flac", "wav", "aac", "m4a", "ogg", "opus"] }],
      });
      if (typeof selected !== "string") return;
      setBusy(true);
      const res = await invoke<{ duration_ms: number }>("audio_load", { path: selected });
      setFilePath(selected);
      setFileName(baseName(selected));
      setDurationMs(res.duration_ms ?? 0);
      setPositionMs(0);
      persistResume(selected, 0);
      try {
        await updateMediaMetadata({ title: baseName(selected), duration_ms: res.duration_ms ?? 0 });
        await setMediaStatus("paused");
      } catch {
        /* 媒体中心不可用时忽略 */
      }
      setBusy(false);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  async function play() {
    setError(null);
    try {
      await invoke("audio_play");
      await setMediaStatus("playing");
    } catch (e) {
      setError(String(e));
    }
  }

  async function pause() {
    try {
      await invoke("audio_pause");
      await setMediaStatus("paused");
      persistResume();
    } catch (e) {
      setError(String(e));
    }
  }

  async function stop() {
    try {
      await invoke("audio_stop");
      setPositionMs(0);
      await setMediaStatus("stopped");
      persistResume(undefined, 0);
    } catch (e) {
      setError(String(e));
    }
  }

  // 真正下发 seek 到 Rust（拖动结束或程序化调用时走这里）
  async function seekTo(ms: number) {
    setPositionMs(ms);
    try {
      await invoke("audio_seek", { positionMs: ms });
      persistResume(undefined, ms);
    } catch (e) {
      setError(String(e));
    }
  }

  // 预览 seek：只更新 UI 位置 + 挂 debounce timer，不重建 ffmpeg 进程。
  // 鼠标拖动与键盘方向键共用：连续操作只在停手 150ms 后提交一次真正的 seek。
  function previewSeek(ms: number) {
    if (!seekingRef.current) seekingRef.current = true;
    seekPendingRef.current = ms;
    setPositionMs(ms);
    if (seekTimerRef.current !== null) window.clearTimeout(seekTimerRef.current);
    seekTimerRef.current = window.setTimeout(() => {
      commitSeek();
    }, 150);
  }

  function onSeekInput(ev: React.ChangeEvent<HTMLInputElement>) {
    previewSeek(Number(ev.target.value));
  }

  // 键盘方向键：自己处理成 ±5 秒并走 debounce，避免原生 step=1 只挪 1ms 且每次按键立即 seek
  function onSeekKeyDown(ev: React.KeyboardEvent<HTMLInputElement>) {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();
    const base = seekPendingRef.current ?? positionMs;
    const delta = ev.key === "ArrowRight" ? 5000 : -5000;
    previewSeek(Math.max(0, Math.min(base + delta, durationMs)));
  }

  // 松手 / 键盘离开：提交一次真正的 seek（拖一整段只触发一次重建）
  function commitSeek() {
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current);
      seekTimerRef.current = null;
    }
    if (!seekingRef.current) return;
    seekingRef.current = false;
    const pending = seekPendingRef.current;
    seekPendingRef.current = null;
    if (pending !== null) void seekTo(pending);
  }

  async function onVolume(ev: React.ChangeEvent<HTMLInputElement>) {
    const v = Number(ev.target.value);
    setVolume(v);
    try {
      await invoke("audio_set_volume", { volume: v / 100 });
    } catch (e) {
      setError(String(e));
    }
  }

  // 每次渲染同步最新 handler 给事件回调
  handlersRef.current = { play, pause, stop, seekTo, playNext, playPrev, handleEnded };

  const sliderMax = durationMs > 0 ? durationMs : 100;

  return (
    <div className="kg-app">
      <TitleBar hasFile={filePath != null} onPickFile={() => void pickFile()} />
      <div className="kg-body">
        <Sidebar />
        <TrackList currentPath={filePath} onPlayAt={playFromList} />
      </div>
      <PlayBar
        fileName={fileName}
        state={state}
        positionMs={positionMs}
        durationMs={durationMs}
        sliderMax={sliderMax}
        onPlay={() => void play()}
        onPause={() => void pause()}
        onStop={() => void stop()}
        onPlayNext={() => void playNext()}
        onPlayPrev={() => void playPrev()}
        onSeekInput={onSeekInput}
        onSeekKeyDown={onSeekKeyDown}
        onCommitSeek={commitSeek}
        onVolume={(e) => void onVolume(e)}
      />
    </div>
  );
}
