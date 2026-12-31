// 中间主区：标题 + 搜索框 + 曲目列表（表头/行）。
import { useLibraryStore, selectDisplayTracks } from "../stores/libraryStore";
import { usePlaylistStore } from "../stores/playlistStore";
import { useSettingsStore } from "../stores/settingsStore";
import { fmtTime, baseName } from "../utils/format";
import type { TrackRow } from "../services/dbService";

interface Props {
  currentPath: string | null;
  onPlayAt: (list: TrackRow[], index: number) => void;
}

export default function TrackList({ currentPath, onPlayAt }: Props) {
  const tracks = useLibraryStore((s) => s.tracks);
  const query = useLibraryStore((s) => s.query);
  const setQuery = useLibraryStore((s) => s.setQuery);
  const displayTracks = useLibraryStore(selectDisplayTracks);
  const activePlaylist = usePlaylistStore((s) => s.activePlaylist);
  const addTrack = usePlaylistStore((s) => s.addTrack);
  const error = useSettingsStore((s) => s.error);

  const count = query.trim() ? displayTracks.length : tracks.length;
  const title = query.trim() ? "搜索结果" : activePlaylist != null ? "我的歌单" : "本地曲库";

  return (
    <section className="kg-main">
      <div className="kg-main-head">
        <div className="kg-main-title">
          {title}
          <span className="kg-main-count">{count} 首</span>
        </div>
        <div className="kg-search">
          <span className="kg-search-ico">⌕</span>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标题 / 艺术家 / 专辑"
          />
        </div>
      </div>

      {error && <div className="kg-error">错误：{error}</div>}

      <div className="kg-track-header">
        <span className="kg-col-title">标题</span>
        <span className="kg-col-artist">艺术家</span>
        <span className="kg-col-album">专辑</span>
        <span className="kg-col-dur">时长</span>
        {activePlaylist != null && <span className="kg-col-add" />}
      </div>
      <ul className="kg-track-list">
        {displayTracks.map((t, i) => (
          <li
            key={t.id}
            className={`kg-track-row ${currentPath === t.path ? "active" : ""}`}
            onClick={() => onPlayAt(displayTracks, i)}
            onDoubleClick={() => void addTrack(t.id)}
            title={activePlaylist != null ? "单击播放 · 双击加入当前歌单" : "单击播放"}
          >
            <span className="kg-col-title">
              <span className="kg-track-index">
                {currentPath === t.path ? "♪" : String(i + 1).padStart(2, "0")}
              </span>
              {t.title ?? baseName(t.path)}
            </span>
            <span className="kg-col-artist">{t.artist ?? "未知艺术家"}</span>
            <span className="kg-col-album">{t.album ?? ""}</span>
            <span className="kg-col-dur">{fmtTime(t.duration_ms ?? 0)}</span>
            {activePlaylist != null && (
              <button
                className="kg-col-add"
                onClick={(e) => { e.stopPropagation(); void addTrack(t.id); }}
                title="加入当前歌单"
              >＋</button>
            )}
          </li>
        ))}
        {displayTracks.length === 0 && (
          <li className="kg-empty">暂无曲目 · 点击左侧「选择目录」扫描你的音乐</li>
        )}
      </ul>
    </section>
  );
}
