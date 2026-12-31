// 左侧栏：全部曲目 / 我的歌单（CRUD + 重命名）/ 曲库扫描。
import { useEffect, useRef, useState } from "react";
import { useLibraryStore } from "../stores/libraryStore";
import { usePlaylistStore } from "../stores/playlistStore";

export default function Sidebar() {
  const playlists = usePlaylistStore((s) => s.playlists);
  const activePlaylist = usePlaylistStore((s) => s.activePlaylist);
  const newListName = usePlaylistStore((s) => s.newListName);
  const setNewListName = usePlaylistStore((s) => s.setNewListName);
  const select = usePlaylistStore((s) => s.select);
  const create = usePlaylistStore((s) => s.create);
  const remove = usePlaylistStore((s) => s.remove);
  const rename = usePlaylistStore((s) => s.rename);

  const scanDir = useLibraryStore((s) => s.scanDir);
  const scanProgress = useLibraryStore((s) => s.scanProgress);
  const scanning = useLibraryStore((s) => s.scanning);
  const pickDir = useLibraryStore((s) => s.pickDir);
  const startScan = useLibraryStore((s) => s.startScan);

  // 歌单重命名：editingId 指向正在编辑的歌单，Enter 提交 / Esc 取消 / 失焦提交
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const editRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editingId != null) editRef.current?.focus();
  }, [editingId]);

  function beginRename(id: number, name: string) {
    setEditingId(id);
    setEditName(name);
  }
  function commitRename() {
    if (editingId != null) void rename(editingId, editName);
    setEditingId(null);
  }

  return (
    <aside className="kg-sidebar">
      <div className="kg-side-group">
        <div className="kg-side-title">音乐库</div>
        <button
          className={`kg-side-item ${activePlaylist == null ? "active" : ""}`}
          onClick={() => void select(null)}
        >
          <span className="kg-side-ico">♬</span> 全部曲目
        </button>
      </div>

      <div className="kg-side-group">
        <div className="kg-side-title">我的歌单</div>
        <div className="kg-playlist-scroll">
          {playlists.map((p) => (
            <div key={p.id} className={`kg-playlist-row ${activePlaylist === p.id ? "active" : ""}`}>
              {editingId === p.id ? (
                <input
                  ref={editRef}
                  className="kg-playlist-rename"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    else if (e.key === "Escape") setEditingId(null);
                  }}
                  onBlur={commitRename}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <>
                  <button
                    className="kg-side-item"
                    onClick={() => void select(p.id)}
                    onDoubleClick={() => beginRename(p.id, p.name)}
                    title="单击打开 · 双击重命名"
                  >
                    <span className="kg-side-ico">▤</span> {p.name}
                  </button>
                  <button
                    className="kg-playlist-edit"
                    onClick={() => beginRename(p.id, p.name)}
                    title={`重命名 ${p.name}`}
                  >✎</button>
                  <button
                    className="kg-playlist-del"
                    onClick={() => void remove(p.id)}
                    title={`删除歌单 ${p.name}`}
                  >✕</button>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="kg-playlist-add">
          <input
            type="text"
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            placeholder="新建歌单名"
            onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
          />
          <button onClick={() => void create()} disabled={!newListName.trim()} title="新建歌单">＋</button>
        </div>
      </div>

      <div className="kg-side-group kg-scan-group">
        <div className="kg-side-title">曲库扫描</div>
        <button className="kg-btn kg-btn-outline" onClick={() => void pickDir()} disabled={scanning}>选择目录</button>
        <button className="kg-btn kg-btn-outline" onClick={() => void startScan()} disabled={scanning || !scanDir}>
          {scanning ? "扫描中…" : "扫描曲库"}
        </button>
        <div className="kg-scan-dir" title={scanDir ?? "未选择目录"}>{scanDir ?? "未选择目录"}</div>
        {scanProgress && (
          <div className="kg-scan-progress">
            {scanProgress.phase === "done"
              ? `完成：+${scanProgress.added} ~${scanProgress.updated} · 跳过 ${scanProgress.skipped} · 失败 ${scanProgress.failed}`
              : `${scanProgress.phase === "listing" ? "读取目录…" : `解析 ${scanProgress.current}/${scanProgress.total}`}${scanProgress.currentPath ? ` · ${scanProgress.currentPath.split(/[\\/]/).pop()}` : ""}`}
          </div>
        )}
      </div>
    </aside>
  );
}
