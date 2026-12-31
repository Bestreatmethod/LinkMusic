// 系统媒体薄封装层（media://key 兜底层）
//
// 设计要点（见《项目结构与模块设计文档》§三.3）：
//  - Rust 侧独占 tauri-plugin-media，前端不直接调用插件；
//  - 初始化 OS 媒体会话，并注册 OS 媒体键回调；
//  - 把插件的 MediaControlEvent 归一化为统一 `media://key` 事件转发给前端；
//  - 提供推送方向的命令（metadata/status/position/clear），由前端在曲目/状态变化时调用。
//
// 插件 OS→app 回调为 partial，本层仅依赖稳定可用的「媒体键事件 + 元数据/状态推送」，
// 其余差异在此收敛，前端不依赖插件自有回调（已有 audio://* 事件兜底）。

use serde_json::json;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_media::{
    InitializeMediaSessionRequest, MediaControlEvent, MediaControlEventType, MediaExt,
    MediaMetadata, PlaybackStatus,
};

// 与 tauri.conf.json 保持一致（待办#3 开放项：productName/identifier 待正式化）
const APP_ID: &str = "com.lenovo.app";
const APP_NAME: &str = "本地音乐播放器";

/// 初始化 OS 媒体会话并注册媒体键回调。在 lib.rs 的 setup 中调用一次。
pub fn init<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let media = app.media();
    media
        .initialize_session(InitializeMediaSessionRequest {
            app_id: APP_ID.to_string(),
            app_name: APP_NAME.to_string(),
        })
        .map_err(|e| e.to_string())?;

    let app_for_handler = app.clone();
    media.set_event_handler(move |evt: MediaControlEvent| {
        let (action, position_ms) = normalize(evt.event_type);
        if action == "ignore" {
            return;
        }
        let payload = match position_ms {
            Some(p) => json!({ "action": action, "position_ms": p }),
            None => json!({ "action": action }),
        };
        let _ = app_for_handler.emit("media://key", payload);
    });
    Ok(())
}

/// 把插件的事件类型归一化为统一动作（前端只认这一组）。
/// FastForward/Rewind 无原生语义，兜底映射到 next/prev。
fn normalize(evt: MediaControlEventType) -> (String, Option<u64>) {
    match evt {
        MediaControlEventType::Play => ("play".to_string(), None),
        MediaControlEventType::Pause => ("pause".to_string(), None),
        MediaControlEventType::PlayPause => ("play_pause".to_string(), None),
        MediaControlEventType::Stop => ("stop".to_string(), None),
        MediaControlEventType::Next => ("next".to_string(), None),
        MediaControlEventType::Previous => ("prev".to_string(), None),
        MediaControlEventType::FastForward => ("next".to_string(), None),
        MediaControlEventType::Rewind => ("prev".to_string(), None),
        MediaControlEventType::SeekTo(pos) => ("seek".to_string(), Some((pos * 1000.0) as u64)),
        MediaControlEventType::SetPosition(pos) => {
            ("seek".to_string(), Some((pos * 1000.0) as u64))
        }
        MediaControlEventType::SetPlaybackRate(_) => ("ignore".to_string(), None),
    }
}

// ============ 推送方向命令（前端 → OS 媒体中心） ============

#[tauri::command]
pub fn media_update_metadata(
    app: AppHandle,
    title: String,
    artist: Option<String>,
    album: Option<String>,
    duration_ms: u64,
    cover_path: Option<String>,
) -> Result<(), String> {
    app.media()
        .set_metadata(MediaMetadata {
            title,
            artist,
            album,
            album_artist: None,
            duration: if duration_ms > 0 {
                Some(duration_ms as f64 / 1000.0)
            } else {
                None
            },
            artwork_url: cover_path,
            artwork_data: None,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn media_set_status(app: AppHandle, status: String) -> Result<(), String> {
    let s = match status.as_str() {
        "playing" => PlaybackStatus::Playing,
        "paused" => PlaybackStatus::Paused,
        _ => PlaybackStatus::Stopped,
    };
    app.media().set_playback_status(s).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn media_set_position(app: AppHandle, position_ms: u64) -> Result<(), String> {
    app.media()
        .set_position(position_ms as f64 / 1000.0)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn media_clear(app: AppHandle) -> Result<(), String> {
    app.media().clear_metadata().map_err(|e| e.to_string())
}
