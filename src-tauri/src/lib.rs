mod commands;
mod db;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

pub struct AppState {
    conn: Mutex<Connection>,
    /// 会话级 Cookie 存储：(host, name, value)；退出应用后清空。
    cookies: Mutex<Vec<(String, String, String)>>,
    /// 进行中的请求取消标记：request_id -> AtomicBool
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }
            Ok(())
        })
        .manage(AppState {
            conn: Mutex::new(db::open_db()),
            cookies: Mutex::new(Vec::new()),
            cancels: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_folders,
            commands::create_folder,
            commands::delete_folder,
            commands::list_saved,
            commands::save_saved,
            commands::delete_saved,
            commands::set_favorite,
            commands::list_favorites,
            commands::list_history,
            commands::get_history_response,
            commands::list_examples,
            commands::save_example,
            commands::delete_example,
            commands::clear_history,
            commands::list_cookies,
            commands::set_cookie,
            commands::delete_cookie,
            commands::clear_cookies,
            commands::import_history,
            commands::export_backup_file,
            commands::reveal_in_folder,
            commands::send_request,
            commands::cancel_request,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run RestLite");
}
