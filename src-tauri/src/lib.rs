// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use tauri::Manager;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

mod audio;
mod media;
mod scan;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_media::init())
        .setup(|app| {
            app.manage(audio::AudioEngine::new(app.handle().clone()));
            // 系统媒体：初始化 OS 会话 + 注册 media://key 兜底层（失败不阻断主流程）
            if let Err(e) = media::init(&app.handle()) {
                eprintln!("media init failed (best-effort): {e}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            audio::audio_load,
            audio::audio_play,
            audio::audio_pause,
            audio::audio_stop,
            audio::audio_seek,
            audio::audio_set_volume,
            media::media_update_metadata,
            media::media_set_status,
            media::media_set_position,
            media::media_clear,
            scan::scan_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
