// 数据库服务层：唯一接触 SQL 的地方（方案 A：前端直跑 SQL，业务逻辑全在 TS）。
// 建表 + 增量 UPSERT + FTS5 搜索 + 歌单/队列/设置。见《项目结构与模块设计文档》§六。
import Database from "@tauri-apps/plugin-sql";

const DB_PATH = "sqlite:music.db";
let dbPromise: Promise<Database> | null = null;

async function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await Database.load(DB_PATH);
      await migrate(db);
      return db;
    })().catch((e) => {
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

/** 首次启动建表（幂等：CREATE IF NOT EXISTS） */
async function migrate(db: Database): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS tracks (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      path               TEXT NOT NULL UNIQUE,
      title              TEXT,
      artist             TEXT,
      album              TEXT,
      album_artist       TEXT,
      genre              TEXT,
      year               INTEGER,
      track_number       INTEGER,
      disc_number        INTEGER,
      duration_ms        INTEGER,
      sample_rate        INTEGER,
      bitrate            INTEGER,
      cover_path         TEXT,
      file_modified_time INTEGER,
      created_at         INTEGER,
      updated_at         INTEGER
    );
  `);
  await db.execute(`
    CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
      title, artist, album, content='tracks', content_rowid='id'
    );
  `);
  // 同步触发器：tracks 增删改 → tracks_fts
  await db.execute(`CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
    INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (new.id, new.title, new.artist, new.album);
  END;`);
  await db.execute(`CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album) VALUES ('delete', old.id, old.title, old.artist, old.album);
  END;`);
  await db.execute(`CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album) VALUES ('delete', old.id, old.title, old.artist, old.album);
    INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (new.id, new.title, new.artist, new.album);
  END;`);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at INTEGER,
      updated_at INTEGER
    );
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS playlist_tracks (
      playlist_id INTEGER NOT NULL,
      track_id INTEGER NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, track_id),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
      FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
    );
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS queue (
      position INTEGER PRIMARY KEY,
      track_id INTEGER NOT NULL,
      FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
    );
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);
}

// ============ 数据类型 ============

export interface TrackRow {
  id: number;
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  album_artist: string | null;
  genre: string | null;
  year: number | null;
  track_number: number | null;
  disc_number: number | null;
  duration_ms: number | null;
  sample_rate: number | null;
  bitrate: number | null;
  cover_path: string | null;
  file_modified_time: number | null;
}

export interface TrackInput {
  path: string;
  title?: string;
  artist?: string;
  album?: string;
  album_artist?: string;
  genre?: string;
  year?: number;
  track_number?: number;
  disc_number?: number;
  duration_ms?: number;
  sample_rate?: number;
  bitrate?: number;
  cover_path?: string;
  file_modified_time: number;
}

// ============ 曲目 CRUD ============

/** 取得某路径已记录的修改时间（用于增量扫描判断） */
export async function getModifiedTime(path: string): Promise<number | null> {
  const db = await getDb();
  const rows = await db.select<{ file_modified_time: number | null }[]>(
    "SELECT file_modified_time FROM tracks WHERE path = $1",
    [path]
  );
  return rows.length > 0 ? rows[0].file_modified_time : null;
}

/** 批量取得所有路径 → 修改时间映射（增量扫描用，避免逐条查 DB） */
export async function getAllModifiedTimes(): Promise<Map<string, number>> {
  const db = await getDb();
  const rows = await db.select<{ path: string; file_modified_time: number | null }[]>(
    "SELECT path, file_modified_time FROM tracks"
  );
  return new Map(rows.map((r) => [r.path, r.file_modified_time ?? 0]));
}

/** 插入或更新一条曲目（按 path 唯一键） */
export async function upsertTrack(t: TrackInput): Promise<void> {
  const db = await getDb();
  const now = Math.floor(Date.now() / 1000);
  await db.execute(
    `INSERT INTO tracks (
      path, title, artist, album, album_artist, genre, year, track_number,
      disc_number, duration_ms, sample_rate, bitrate, cover_path,
      file_modified_time, created_at, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
    ON CONFLICT(path) DO UPDATE SET
      title=excluded.title, artist=excluded.artist, album=excluded.album,
      album_artist=excluded.album_artist, genre=excluded.genre, year=excluded.year,
      track_number=excluded.track_number, disc_number=excluded.disc_number,
      duration_ms=excluded.duration_ms, sample_rate=excluded.sample_rate,
      bitrate=excluded.bitrate, cover_path=excluded.cover_path,
      file_modified_time=excluded.file_modified_time, updated_at=excluded.updated_at`,
    [
      t.path, t.title ?? null, t.artist ?? null, t.album ?? null,
      t.album_artist ?? null, t.genre ?? null, t.year ?? null,
      t.track_number ?? null, t.disc_number ?? null, t.duration_ms ?? null,
      t.sample_rate ?? null, t.bitrate ?? null, t.cover_path ?? null,
      t.file_modified_time, now,
    ]
  );
}

/** 按路径取曲目（断点续播恢复时长用） */
export async function getTrackByPath(path: string): Promise<TrackRow | null> {
  const db = await getDb();
  const rows = await db.select<TrackRow[]>("SELECT * FROM tracks WHERE path = $1", [path]);
  return rows.length > 0 ? rows[0] : null;
}

/** 列出全部曲目（按标题/艺术家排序） */
export async function getAllTracks(): Promise<TrackRow[]> {
  const db = await getDb();
  return db.select<TrackRow[]>(
    "SELECT * FROM tracks ORDER BY COALESCE(artist,''), COALESCE(album,''), COALESCE(title,''), path"
  );
}

/** FTS5 全文搜索（标题/艺术家/专辑） */
export async function searchTracks(query: string): Promise<TrackRow[]> {
  const db = await getDb();
  const q = query.trim();
  if (!q) return getAllTracks();
  // 转义 FTS5 查询串：把输入包成短语，避免特殊语法报错
  const escaped = q.replace(/"/g, '""');
  return db.select<TrackRow[]>(
    `SELECT t.* FROM tracks_fts f JOIN tracks t ON t.id = f.rowid
     WHERE tracks_fts MATCH $1 ORDER BY bm25(tracks_fts), t.title`,
    [`"${escaped}"*`]
  );
}

// ============ 设置（断点续播等） ============

export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<{ value: string }[]>(
    "SELECT value FROM settings WHERE key = $1", [key]
  );
  return rows.length > 0 ? rows[0].value : null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings(key, value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [key, value]
  );
}

// ============ 播放列表 ============

export interface PlaylistRow {
  id: number;
  name: string;
  created_at: number | null;
  updated_at: number | null;
}

export async function getAllPlaylists(): Promise<PlaylistRow[]> {
  const db = await getDb();
  return db.select<PlaylistRow[]>("SELECT * FROM playlists ORDER BY name, id");
}

export async function createPlaylist(name: string): Promise<number> {
  const db = await getDb();
  const now = Math.floor(Date.now() / 1000);
  const res = await db.execute(
    "INSERT INTO playlists(name, created_at, updated_at) VALUES ($1,$2,$2)",
    [name, now]
  );
  return res.lastInsertId ?? 0;
}

export async function renamePlaylist(id: number, name: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE playlists SET name=$1, updated_at=$2 WHERE id=$3",
    [name, Math.floor(Date.now() / 1000), id]
  );
}

export async function deletePlaylist(id: number): Promise<void> {
  const db = await getDb();
  // 先清 playlist_tracks（无 ON DELETE CASCADE 时保险），再删歌单
  await db.execute("DELETE FROM playlist_tracks WHERE playlist_id=$1", [id]);
  await db.execute("DELETE FROM playlists WHERE id=$1", [id]);
}

/** 取某歌单的曲目（按 position 排序） */
export async function getPlaylistTracks(playlistId: number): Promise<TrackRow[]> {
  const db = await getDb();
  return db.select<TrackRow[]>(
    `SELECT t.* FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
     WHERE pt.playlist_id = $1 ORDER BY pt.position`,
    [playlistId]
  );
}

export async function addTrackToPlaylist(playlistId: number, trackId: number): Promise<void> {
  const db = await getDb();
  // 取当前最大 position + 1
  const rows = await db.select<{ max_pos: number | null }[]>(
    "SELECT MAX(position) AS max_pos FROM playlist_tracks WHERE playlist_id=$1",
    [playlistId]
  );
  const pos = (rows[0]?.max_pos ?? -1) + 1;
  await db.execute(
    "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position) VALUES ($1,$2,$3)",
    [playlistId, trackId, pos]
  );
}

export async function removeTrackFromPlaylist(playlistId: number, trackId: number): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM playlist_tracks WHERE playlist_id=$1 AND track_id=$2",
    [playlistId, trackId]
  );
}

// ============ 队列 ============

export async function saveQueue(trackIds: number[]): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM queue");
  let pos = 0;
  for (const id of trackIds) {
    await db.execute("INSERT INTO queue(position, track_id) VALUES ($1,$2)", [pos++, id]);
  }
}

export async function getQueueTracks(): Promise<TrackRow[]> {
  const db = await getDb();
  return db.select<TrackRow[]>(
    `SELECT t.* FROM queue q JOIN tracks t ON t.id = q.track_id ORDER BY q.position`
  );
}
