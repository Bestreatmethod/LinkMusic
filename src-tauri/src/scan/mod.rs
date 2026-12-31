// 目录扫描模块：遍历目录返回音频文件路径 + 修改时间，供前端做增量扫描与元数据解析。
// 设计（见《项目结构与模块设计文档》§三.4）：
//  - 仅返回音频扩展名文件；modified_time 为 Unix 秒，用于比对 tracks.file_modified_time
//  - 递归/非递归由参数控制；单目录读取失败跳过，不阻断整体
use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    pub modified_time: i64,
}

const AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "wav", "aac", "m4a", "ogg", "opus", "wma", "aiff", "aif", "mp4", "m4b",
];

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.iter().any(|x| x.eq_ignore_ascii_case(e)))
        .unwrap_or(false)
}

fn modified_secs(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn walk(dir: &Path, recursive: bool, out: &mut Vec<ScannedFile>) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if is_audio(&path) {
                out.push(ScannedFile {
                    path: path.to_string_lossy().into_owned(),
                    modified_time: modified_secs(&path),
                });
            }
        } else if recursive && path.is_dir() {
            walk(&path, recursive, out);
        }
    }
}

/// 扫描目录，返回音频文件列表。
/// 前端据此比对 DB 中已有记录的 file_modified_time 做增量解析。
#[tauri::command]
pub fn scan_directory(path: String, recursive: bool) -> Result<Vec<ScannedFile>, String> {
    let root = Path::new(&path);
    if !root.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let mut out = Vec::new();
    walk(root, recursive, &mut out);
    // 稳定排序，便于前端展示与断点续扫
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}
