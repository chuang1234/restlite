mod commands;
mod db;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

pub struct AppState {
    conn: Mutex<Connection>,
    /// Cookie 存储：内存 + SQLite 持久化，重启应用后保留。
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
        .manage({
            let conn = Mutex::new(db::open_db());
            let initial_cookies = {
                let c = conn.lock().expect("lock db for cookies");
                db::load_cookies(&c)
            };
            AppState {
                conn,
                cookies: Mutex::new(initial_cookies),
                cancels: Mutex::new(HashMap::new()),
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_folders,
            commands::create_folder,
            commands::delete_folder,
            commands::rename_folder,
            commands::set_saved_folder,
            commands::list_saved,
            commands::save_saved,
            commands::delete_saved,
            commands::set_favorite,
            commands::list_favorites,
            commands::set_saved_tags,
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
            commands::save_response_file,
            commands::reveal_in_folder,
            commands::send_request,
            commands::cancel_request,
            commands::compute_digest,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run RestLite");
}
