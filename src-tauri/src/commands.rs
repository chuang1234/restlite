use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::AppState;
use crate::db;
use rusqlite::Connection;

// ---------- 数据结构 ----------

#[derive(Debug, Serialize, Deserialize)]
pub struct Folder {
    pub id: i64,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SavedRequest {
    pub id: i64,
    pub name: String,
    pub method: String,
    pub url: String,
    pub headers: String,
    pub params: String,
    pub body: String,
    pub body_type: String,
    pub folder_id: Option<i64>,
    pub is_favorite: bool,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub extracts: String,
    #[serde(default)]
    pub asserts: String,
    #[serde(default)]
    pub pre_script: String,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub sign_config: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: i64,
    pub method: String,
    pub url: String,
    pub status_code: Option<i64>,
    pub duration_ms: i64,
    pub snapshot: String,
    pub created_at: i64,
    #[serde(default)]
    pub response_saved: bool,
    #[serde(default)]
    pub response_status_text: String,
    #[serde(default)]
    pub response_headers: String,
    #[serde(default)]
    pub response_body: String,
    #[serde(default)]
    pub response_is_binary: bool,
    #[serde(default)]
    pub response_content_type: String,
    #[serde(default)]
    pub response_body_size: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct HistoryResponse {
    pub id: i64,
    pub status: i64,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub is_binary: bool,
    pub content_type: String,
    pub body_size: i64,
    pub duration_ms: i64,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ResponseExample {
    pub id: i64,
    pub name: String,
    pub method: String,
    pub url: String,
    pub status: i64,
    pub status_text: String,
    pub duration_ms: i64,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub is_binary: bool,
    pub content_type: String,
    pub body_size: i64,
    pub created_at: i64,
}

#[derive(Debug, Deserialize)]
pub struct ResponseExampleInput {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub url: String,
    pub status: i64,
    #[serde(default)]
    pub status_text: String,
    #[serde(default)]
    pub duration_ms: i64,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub is_binary: bool,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub body_size: i64,
}

#[derive(Debug, Deserialize)]
pub struct SavedRequestInput {
    pub id: Option<i64>,
    pub name: String,
    pub method: String,
    pub url: String,
    pub headers: String,
    pub params: String,
    pub body: String,
    pub body_type: String,
    pub folder_id: Option<i64>,
    pub is_favorite: bool,
    #[serde(default = "default_json_array")]
    pub extracts: String,
    #[serde(default = "default_json_array")]
    pub asserts: String,
    #[serde(default)]
    pub pre_script: String,
    #[serde(default = "default_json_array")]
    pub tags: String,
    #[serde(default)]
    pub sign_config: String,
}

fn default_json_array() -> String {
    "[]".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormField {
    pub key: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub file_type: Option<String>,
    #[serde(default)]
    pub data_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RequestOptions {
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub follow_redirects: Option<bool>,
    #[serde(default)]
    pub proxy: Option<String>,
    #[serde(default)]
    pub accept_invalid_certs: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendRequestInput {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
    pub body_type: String,
    #[serde(default)]
    pub form_data: Option<Vec<FormField>>,
    #[serde(default)]
    pub options: Option<RequestOptions>,
    /// 前端生成的自增 id，用于取消进行中的请求；不参与历史快照落库时的逻辑。
    #[serde(default)]
    pub request_id: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub is_binary: bool,
    pub content_type: String,
    pub body_size: usize,
    pub duration_ms: i64,
    #[serde(default)]
    pub ttfb_ms: i64,
    #[serde(default)]
    pub body_ms: i64,
    #[serde(default)]
    pub final_url: String,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------- 文件夹（归档分组） ----------

#[tauri::command]
pub fn list_folders(state: State<'_, AppState>) -> Result<Vec<Folder>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, created_at FROM folders ORDER BY id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Folder {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_folder(state: State<'_, AppState>, name: String) -> Result<Folder, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("文件夹名称不能为空".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let created_at = now_millis();
    conn.execute(
        "INSERT INTO folders (name, created_at) VALUES (?1, ?2)",
        (&name, created_at),
    )
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            format!("文件夹「{}」已存在", name)
        } else {
            e.to_string()
        }
    })?;
    let id = conn.last_insert_rowid();
    Ok(Folder {
        id,
        name,
        created_at,
    })
}

#[tauri::command]
pub fn delete_folder(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM folders WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn rename_folder(state: State<'_, AppState>, id: i64, name: String) -> Result<Folder, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("文件夹名称不能为空".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute(
            "UPDATE folders SET name = ?2 WHERE id = ?1",
            (id, &name),
        )
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                format!("文件夹「{}」已存在", name)
            } else {
                e.to_string()
            }
        })?;
    if affected == 0 {
        return Err("分组不存在或已被删除".into());
    }
    Ok(Folder {
        id,
        name,
        created_at: now_millis(),
    })
}

#[tauri::command]
pub fn set_saved_folder(
    state: State<'_, AppState>,
    id: i64,
    folder_id: Option<i64>,
) -> Result<bool, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute(
            "UPDATE saved_requests SET folder_id = ?2, updated_at = ?3 WHERE id = ?1",
            (id, folder_id, now_millis()),
        )
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

// ---------- 保存的请求（归档 / 收藏） ----------

#[tauri::command]
pub fn list_saved(
    state: State<'_, AppState>,
    folder_id: Option<i64>,
) -> Result<Vec<SavedRequest>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let map_row = |row: &rusqlite::Row<'_>| {
        Ok(SavedRequest {
            id: row.get(0)?,
            name: row.get(1)?,
            method: row.get(2)?,
            url: row.get(3)?,
            headers: row.get(4)?,
            params: row.get(5)?,
            body: row.get(6)?,
            body_type: row.get(7)?,
            folder_id: row.get(8)?,
            is_favorite: row.get::<_, i64>(9)? != 0,
            created_at: row.get(10)?,
            updated_at: row.get(11)?,
            extracts: row.get(12)?,
            asserts: row.get(13)?,
            pre_script: row.get(14)?,
            tags: row.get(15)?,
            sign_config: row.get(16)?,
        })
    };
    // 归档 = 全部已保存请求（包含已收藏的，收藏只是额外标记，不影响归档）。
    match folder_id {
        Some(fid) => {
            let mut stmt = conn
                .prepare("SELECT id, name, method, url, headers, params, body, body_type, folder_id, is_favorite, created_at, updated_at, extracts, asserts, pre_script, tags, sign_config FROM saved_requests WHERE folder_id = ?1 ORDER BY updated_at DESC")
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([fid], map_row).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
        None => {
            let mut stmt = conn
                .prepare("SELECT id, name, method, url, headers, params, body, body_type, folder_id, is_favorite, created_at, updated_at, extracts, asserts, pre_script, tags, sign_config FROM saved_requests ORDER BY updated_at DESC")
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], map_row).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
    }
}

#[tauri::command]
pub fn save_saved(
    state: State<'_, AppState>,
    input: SavedRequestInput,
) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let now = now_millis();
    if let Some(id) = input.id {
        let affected = conn
            .execute(
                "UPDATE saved_requests SET name = ?2, method = ?3, url = ?4, headers = ?5, params = ?6, body = ?7, body_type = ?8, folder_id = ?9, is_favorite = ?10, updated_at = ?11, extracts = ?12, asserts = ?13, pre_script = ?14, tags = ?15, sign_config = ?16 WHERE id = ?1",
                (
                    &id,
                    &input.name,
                    &input.method,
                    &input.url,
                    &input.headers,
                    &input.params,
                    &input.body,
                    &input.body_type,
                    input.folder_id,
                    input.is_favorite as i64,
                    now,
                    &input.extracts,
                    &input.asserts,
                    &input.pre_script,
                    &input.tags,
                    &input.sign_config,
                ),
            )
            .map_err(|e| e.to_string())?;
        if affected > 0 {
            return Ok(id);
        }
        // 目标记录已不存在（例如刚被删除）：按新建处理，避免 UPDATE 0 行静默丢数据。
    }
    conn.execute(
        "INSERT INTO saved_requests (name, method, url, headers, params, body, body_type, folder_id, is_favorite, created_at, updated_at, extracts, asserts, pre_script, tags, sign_config) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        (
            &input.name,
            &input.method,
            &input.url,
            &input.headers,
            &input.params,
            &input.body,
            &input.body_type,
            input.folder_id,
            input.is_favorite as i64,
            now,
            now,
            &input.extracts,
            &input.asserts,
            &input.pre_script,
            &input.tags,
            &input.sign_config,
        ),
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn delete_saved(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute("DELETE FROM saved_requests WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

#[tauri::command]
pub fn set_favorite(
    state: State<'_, AppState>,
    id: i64,
    favorite: bool,
) -> Result<bool, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute(
            "UPDATE saved_requests SET is_favorite = ?2, updated_at = ?3 WHERE id = ?1",
            (id, favorite as i64, now_millis()),
        )
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

#[tauri::command]
pub fn list_favorites(state: State<'_, AppState>) -> Result<Vec<SavedRequest>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, method, url, headers, params, body, body_type, folder_id, is_favorite, created_at, updated_at, extracts, asserts, pre_script, tags, sign_config FROM saved_requests WHERE is_favorite = 1 ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(SavedRequest {
                id: row.get(0)?,
                name: row.get(1)?,
                method: row.get(2)?,
                url: row.get(3)?,
                headers: row.get(4)?,
                params: row.get(5)?,
                body: row.get(6)?,
                body_type: row.get(7)?,
                folder_id: row.get(8)?,
                is_favorite: row.get::<_, i64>(9)? != 0,
                created_at: row.get(10)?,
                updated_at: row.get(11)?,
                extracts: row.get(12)?,
                asserts: row.get(13)?,
                pre_script: row.get(14)?,
                tags: row.get(15)?,
                sign_config: row.get(16)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_saved_tags(
    state: State<'_, AppState>,
    id: i64,
    tags: Vec<String>,
) -> Result<bool, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let affected = conn
        .execute(
            "UPDATE saved_requests SET tags = ?2, updated_at = ?3 WHERE id = ?1",
            (id, tags_json, now_millis()),
        )
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

// ---------- 历史记录 ----------

#[tauri::command]
pub fn list_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<HistoryEntry>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let limit = limit.unwrap_or(200);
    let mut stmt = conn
        .prepare("SELECT id, method, url, status_code, duration_ms, snapshot, created_at, response_saved, response_status_text, response_headers, response_body, response_is_binary, response_content_type, response_body_size FROM history ORDER BY created_at DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([limit], |row| {
            Ok(HistoryEntry {
                id: row.get(0)?,
                method: row.get(1)?,
                url: row.get(2)?,
                status_code: row.get(3)?,
                duration_ms: row.get(4)?,
                snapshot: row.get(5)?,
                created_at: row.get(6)?,
                response_saved: row.get::<_, i64>(7).unwrap_or(0) != 0,
                response_status_text: row.get(8).unwrap_or_default(),
                response_headers: row.get(9).unwrap_or_default(),
                response_body: row.get(10).unwrap_or_default(),
                response_is_binary: row.get::<_, i64>(11).unwrap_or(0) != 0,
                response_content_type: row.get(12).unwrap_or_default(),
                response_body_size: row.get(13).unwrap_or(0),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// 读取某条历史记录对应的响应快照；旧记录或导入记录没有响应时返回 None。
#[tauri::command]
pub fn get_history_response(
    state: State<'_, AppState>,
    id: i64,
) -> Result<Option<HistoryResponse>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, status_code, response_status_text, response_headers, response_body, response_is_binary, response_content_type, response_body_size, duration_ms, created_at, response_saved FROM history WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([id]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let saved: i64 = row.get(10).unwrap_or(0);
        let status_code: Option<i64> = row.get(1).unwrap_or(None);
        // 未保存过输出的旧记录才返回 None；失败/取消记录已把错误信息写入输出字段，同样回读。
        if saved == 0 {
            return Ok(None);
        }
        let headers_json: String = row.get(3).unwrap_or_else(|_| "[]".to_string());
        let headers: Vec<(String, String)> = serde_json::from_str(&headers_json).unwrap_or_default();
        let is_binary = row.get::<_, i64>(5).unwrap_or(0) != 0;
        Ok(Some(HistoryResponse {
            id: row.get(0).map_err(|e| e.to_string())?,
            status: status_code.unwrap_or(0),
            status_text: row.get(2).unwrap_or_default(),
            headers,
            body: row.get(4).unwrap_or_default(),
            is_binary,
            content_type: row.get(6).unwrap_or_default(),
            body_size: row.get(7).unwrap_or(0),
            duration_ms: row.get(8).unwrap_or(0),
            created_at: row.get(9).unwrap_or(0),
        }))
    } else {
        Ok(None)
    }
}

// ---------- 响应示例 ----------

#[tauri::command]
pub fn list_examples(state: State<'_, AppState>) -> Result<Vec<ResponseExample>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, method, url, status, status_text, duration_ms, headers, body, is_binary, content_type, body_size, created_at FROM response_examples ORDER BY created_at DESC, id DESC LIMIT 200")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let headers_json: String = row.get(7)?;
            Ok(ResponseExample {
                id: row.get(0)?,
                name: row.get(1)?,
                method: row.get(2)?,
                url: row.get(3)?,
                status: row.get(4)?,
                status_text: row.get(5)?,
                duration_ms: row.get(6)?,
                headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                body: row.get(8)?,
                is_binary: row.get::<_, i64>(9)? != 0,
                content_type: row.get(10)?,
                body_size: row.get(11)?,
                created_at: row.get(12)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_example(
    state: State<'_, AppState>,
    input: ResponseExampleInput,
) -> Result<i64, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("示例名称不能为空".into());
    }
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let headers_json = serde_json::to_string(&input.headers).unwrap_or_else(|_| "[]".to_string());
    let body: String = if input.is_binary {
        String::new()
    } else {
        input.body.chars().take(1_000_000).collect()
    };
    let now = now_millis();
    if let Some(id) = input.id {
        conn.execute(
            "UPDATE response_examples SET name = ?2, method = ?3, url = ?4, status = ?5, status_text = ?6, duration_ms = ?7, headers = ?8, body = ?9, is_binary = ?10, content_type = ?11, body_size = ?12 WHERE id = ?1",
            (
                id,
                &name,
                &input.method,
                &input.url,
                input.status,
                &input.status_text,
                input.duration_ms,
                headers_json,
                body,
                input.is_binary as i64,
                &input.content_type,
                input.body_size,
            ),
        )
        .map_err(|e| e.to_string())?;
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO response_examples (name, method, url, status, status_text, duration_ms, headers, body, is_binary, content_type, body_size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        (
            &name,
            &input.method,
            &input.url,
            input.status,
            &input.status_text,
            input.duration_ms,
            headers_json,
            body,
            input.is_binary as i64,
            &input.content_type,
            input.body_size,
            now,
        ),
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn delete_example(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute("DELETE FROM response_examples WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

#[tauri::command]
pub fn clear_history(state: State<'_, AppState>) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM history", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct HistoryImport {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub status_code: Option<i64>,
    #[serde(default)]
    pub duration_ms: i64,
    #[serde(default)]
    pub snapshot: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub response_status_text: String,
    #[serde(default)]
    pub response_headers: String,
    #[serde(default)]
    pub response_body: String,
    #[serde(default)]
    pub response_is_binary: bool,
    #[serde(default)]
    pub response_content_type: String,
    #[serde(default)]
    pub response_body_size: i64,
}

#[tauri::command]
pub fn import_history(
    state: State<'_, AppState>,
    entries: Vec<HistoryImport>,
) -> Result<usize, String> {
    let mut conn = state.conn.lock().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut count = 0usize;
    {
        let mut stmt = tx
            .prepare("INSERT INTO history (method, url, status_code, duration_ms, snapshot, response_status_text, response_headers, response_body, response_is_binary, response_content_type, response_body_size, response_saved, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)")
            .map_err(|e| e.to_string())?;
        for e in entries {
            if e.method.trim().is_empty() || e.url.trim().is_empty() {
                continue;
            }
            let created = if e.created_at > 0 { e.created_at } else { now_millis() };
            let has_output = !e.response_status_text.is_empty()
                || !e.response_headers.is_empty()
                || !e.response_body.is_empty()
                || e.response_body_size > 0;
            let response_saved = if has_output { 1i64 } else { 0i64 };
            stmt.execute((
                if e.method.trim().is_empty() { "GET".to_string() } else { e.method.trim().to_uppercase() },
                e.url.trim(),
                e.status_code,
                e.duration_ms,
                if e.snapshot.is_empty() { "{}".to_string() } else { e.snapshot },
                e.response_status_text,
                if e.response_headers.is_empty() { "[]".to_string() } else { e.response_headers },
                e.response_body,
                e.response_is_binary as i64,
                e.response_content_type,
                e.response_body_size,
                response_saved,
                created,
            ))
            .map_err(|err| err.to_string())?;
            count += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

// ---------- 备份文件导出 ----------

fn backup_dir() -> std::path::PathBuf {
    for key in ["USERPROFILE", "HOME"] {
        if let Ok(home) = std::env::var(key) {
            let base = std::path::PathBuf::from(home);
            let downloads = base.join("Downloads");
            if downloads.is_dir() {
                return downloads;
            }
        }
    }
    std::env::temp_dir()
}

/// 把文本文件写入本机「下载」文件夹，返回完整文件路径。
#[tauri::command]
pub fn export_backup_file(content: String, filename: String) -> Result<String, String> {
    let allowed_ext = [".json", ".html", ".htm", ".xml", ".txt", ".junit"];
    let safe: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let mut safe = safe.trim_matches('.').to_string();
    let lower = safe.to_lowercase();
    let has_ext = allowed_ext.iter().any(|ext| lower.ends_with(ext));
    if safe.is_empty() {
        safe = format!("restlite-backup-{}.json", now_millis());
    } else if !has_ext {
        safe.push_str(".json");
    }
    let dir = backup_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建导出目录：{}", e))?;
    let path = dir.join(&safe);
    std::fs::write(&path, content.as_bytes()).map_err(|e| format!("写入文件失败：{}", e))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 允许作为响应文件保存的常见扩展名（含二进制类型）。
const RESPONSE_FILE_EXTS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".pdf", ".zip", ".gz",
    ".tar", ".tar.gz", ".mp3", ".mp4", ".bin", ".csv", ".json", ".txt", ".xml",
    ".woff", ".woff2",
];

/// 把二进制响应（base64）解码后写入本机「下载」文件夹，返回完整文件路径；同名自动追加序号避免覆盖。
#[tauri::command]
pub fn save_response_file(filename: String, base64: String) -> Result<String, String> {
    let mut name: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .map(|c| if c == ' ' { '_' } else { c })
        .collect();
    let lower = name.to_lowercase();
    let has_ext = RESPONSE_FILE_EXTS.iter().any(|e| lower.ends_with(e));
    if name.is_empty() {
        name = format!("restlite-response-{}.bin", now_millis());
    } else if !has_ext {
        name.push_str(".bin");
    }

    let dir = backup_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建导出目录：{}", e))?;
    let bytes = base64_decode(&base64)?;

    let mut path = dir.join(&name);
    if path.exists() {
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "response".to_string());
        let ext = path
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        let mut i = 1;
        loop {
            let candidate = dir.join(format!("{}_{}{}", stem, i, ext));
            if !candidate.exists() {
                path = candidate;
                break;
            }
            i += 1;
        }
    }
    std::fs::write(&path, &bytes).map_err(|e| format!("写入文件失败：{}", e))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 在系统文件管理器中定位刚导出的备份文件。
#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err("文件不存在".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持定位文件".into())
}

// ---------- Cookies（会话内轻量存储） ----------

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CookieItem {
    pub host: String,
    pub name: String,
    pub value: String,
}

#[tauri::command]
pub fn list_cookies(state: State<'_, AppState>) -> Result<Vec<CookieItem>, String> {
    let jar = state.cookies.lock().map_err(|e| e.to_string())?;
    Ok(jar
        .iter()
        .map(|(host, name, value)| CookieItem {
            host: host.clone(),
            name: name.clone(),
            value: value.clone(),
        })
        .collect())
}

#[tauri::command]
pub fn set_cookie(
    state: State<'_, AppState>,
    host: String,
    name: String,
    value: String,
) -> Result<(), String> {
    let host = host.trim().trim_start_matches("https://").trim_start_matches("http://").to_string();
    let name = name.trim().to_string();
    if host.is_empty() || name.is_empty() {
        return Err("Cookie 域名和名称不能为空".into());
    }
    let value = value.trim().to_string();
    {
        let mut jar = state.cookies.lock().map_err(|e| e.to_string())?;
        jar.retain(|(h, n, _)| !(h == &host && n == &name));
        jar.push((host.clone(), name.clone(), value.clone()));
    }
    if let Ok(conn) = state.conn.lock() {
        db::upsert_cookie(&conn, &host, &name, &value);
    }
    Ok(())
}

#[tauri::command]
pub fn delete_cookie(state: State<'_, AppState>, host: String, name: String) -> Result<(), String> {
    let host = host.trim().to_string();
    let name = name.trim().to_string();
    {
        let mut jar = state.cookies.lock().map_err(|e| e.to_string())?;
        jar.retain(|(h, n, _)| !(h == &host && n == &name));
    }
    if let Ok(conn) = state.conn.lock() {
        db::delete_cookie_db(&conn, &host, &name);
    }
    Ok(())
}

#[tauri::command]
pub fn clear_cookies(state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut jar = state.cookies.lock().map_err(|e| e.to_string())?;
        jar.clear();
    }
    if let Ok(conn) = state.conn.lock() {
        db::clear_cookies_db(&conn);
    }
    Ok(())
}

fn store_set_cookie(state: &State<'_, AppState>, host: &str, header: &str) {
    let first = header.split(';').next().unwrap_or("").trim();
    let Some((name, value)) = first.split_once('=') else {
        return;
    };
    let name = name.trim();
    if name.is_empty() {
        return;
    }
    let lower = header.to_ascii_lowercase();
    let expired = lower.contains("max-age=0")
        || lower.contains("max-age=-")
        || lower.contains("expires=thu, 01 jan 1970");
    if let Ok(mut jar) = state.cookies.lock() {
        jar.retain(|(h, n, _)| !(h == host && n == name));
        if !expired {
            jar.push((host.to_string(), name.to_string(), value.trim().to_string()));
        }
    }
    if let Ok(conn) = state.conn.lock() {
        if expired {
            db::delete_cookie_db(&conn, host, name);
        } else {
            db::upsert_cookie(&conn, host, name, value.trim());
        }
    }
}

fn cookie_header_for(state: &State<'_, AppState>, host: &str) -> Option<String> {
    let jar = state.cookies.lock().ok()?;
    let matched: Vec<String> = jar
        .iter()
        .filter(|(h, _, _)| host == h || host.ends_with(&format!(".{}", h)))
        .map(|(_, n, v)| format!("{}={}", n, v))
        .collect();
    if matched.is_empty() {
        None
    } else {
        Some(matched.join("; "))
    }
}

// ---------- Base64（手动实现，避免额外依赖） ----------

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let s = input.trim();
    let payload = if let Some(idx) = s.find("base64,") {
        &s[idx + 7..]
    } else {
        s
    };
    let mut out = Vec::with_capacity(payload.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in payload.bytes() {
        if b == b'=' || b.is_ascii_whitespace() {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err("文件内容 Base64 解码失败".into()),
        } as u32;
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

// ---------- multipart/form-data 手动构建 ----------

fn escape_quoted(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace(['\r', '\n'], " ")
}

fn build_multipart(fields: &[FormField], seed: i64) -> Result<(Vec<u8>, String), String> {
    let boundary = format!("----RestLiteBoundary{:x}{:x}", seed, fields.len());
    let mut out: Vec<u8> = Vec::new();
    for f in fields {
        let has_file = f.data_base64.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
        if f.key.trim().is_empty() && f.value.is_empty() && !has_file {
            continue;
        }
        out.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
        if has_file {
            let bytes = base64_decode(f.data_base64.as_deref().unwrap_or(""))?;
            let filename = f.file_name.as_deref().unwrap_or("file");
            let ctype = f
                .file_type
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("application/octet-stream");
            out.extend_from_slice(
                format!(
                    "Content-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\n",
                    escape_quoted(&f.key),
                    escape_quoted(filename)
                )
                .as_bytes(),
            );
            out.extend_from_slice(format!("Content-Type: {}\r\n\r\n", ctype).as_bytes());
            out.extend_from_slice(&bytes);
            out.extend_from_slice(b"\r\n");
        } else {
            out.extend_from_slice(
                format!(
                    "Content-Disposition: form-data; name=\"{}\"\r\n\r\n",
                    escape_quoted(&f.key)
                )
                .as_bytes(),
            );
            out.extend_from_slice(f.value.as_bytes());
            out.extend_from_slice(b"\r\n");
        }
    }
    out.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());
    Ok((out, boundary))
}

// ---------- HTTP 发送 ----------

fn is_textual_response(content_type: &str, bytes: &[u8]) -> bool {
    let ct = content_type.to_ascii_lowercase();
    if ct.starts_with("image/")
        || ct.starts_with("audio/")
        || ct.starts_with("video/")
        || ct.contains("pdf")
        || ct.contains("octet-stream")
        || ct.contains("zip")
        || ct.contains("gzip")
        || ct.contains("protobuf")
        || ct.contains("font")
        || ct.contains("wasm")
    {
        return false;
    }
    if ct.is_empty() {
        if bytes.is_empty() {
            return true;
        }
        return match std::str::from_utf8(bytes) {
            Ok(s) => !s.chars().any(|c| c == '\0' || ((c as u32) < 0x09)),
            Err(_) => false,
        };
    }
    true
}

fn history_snapshot(input: &SendRequestInput) -> String {
    let mut clone = input.clone();
    clone.request_id = None;
    // 避免大文件 Base64 把历史表撑爆
    if let Some(fields) = clone.form_data.as_mut() {
        let total: usize = fields
            .iter()
            .map(|f| f.data_base64.as_deref().map(|s| s.len()).unwrap_or(0))
            .sum();
        if total > 300_000 {
            for f in fields.iter_mut() {
                f.data_base64 = None;
            }
        }
    }
    serde_json::to_string(&clone).unwrap_or_default()
}

/// 统一写入一条历史快照：同时保存本次请求的完整输入快照与输出快照。
/// 成功时输出为真实响应；失败/取消时输出为错误信息（status 为 NULL）。
#[allow(clippy::too_many_arguments)]
fn record_history(
    conn: &Connection,
    input: &SendRequestInput,
    final_url: &str,
    status: Option<i64>,
    status_text: &str,
    headers_json: &str,
    body: &str,
    is_binary: bool,
    content_type: &str,
    body_size: i64,
    duration_ms: i64,
) {
    let snapshot = history_snapshot(input);
    let _ = conn.execute(
        "INSERT INTO history (method, url, status_code, duration_ms, snapshot, response_status_text, response_headers, response_body, response_is_binary, response_content_type, response_body_size, response_saved, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        (
            input.method.to_uppercase(),
            final_url,
            status,
            duration_ms,
            snapshot,
            status_text,
            headers_json,
            body,
            is_binary as i64,
            content_type,
            body_size,
            1i64,
            now_millis(),
        ),
    );
}

/// 计算普通摘要（MD5 / SHA-1 / SHA-256）并返回原始字节；HMAC-SHA256 由前端 Web Crypto 完成，不走此命令。
#[tauri::command]
pub fn compute_digest(algorithm: String, base: String) -> Result<Vec<u8>, String> {
    let bytes = match algorithm.as_str() {
        "md5" => md5::compute(base.as_bytes()).to_vec(),
        "sha1" => {
            use sha1::Digest as _;
            sha1::Sha1::digest(base.as_bytes()).to_vec()
        }
        "sha256" => {
            use sha2::Digest as _;
            sha2::Sha256::digest(base.as_bytes()).to_vec()
        }
        other => return Err(format!("unsupported digest algorithm: {other}")),
    };
    Ok(bytes)
}

#[tauri::command]
pub fn cancel_request(state: State<'_, AppState>, request_id: u64) -> Result<bool, String> {
    let map = state.cancels.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = map.get(&request_id) {
        flag.store(true, Ordering::SeqCst);
        return Ok(true);
    }
    Ok(false)
}

async fn wait_cancelled(flag: Option<Arc<AtomicBool>>) {
    match flag {
        Some(f) => {
            while !f.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
        }
        // 没有取消标记时永不就绪，避免无意义的轮询
        None => std::future::pending::<()>().await,
    }
}

fn is_cancelled(flag: &Option<Arc<AtomicBool>>) -> bool {
    flag.as_ref()
        .map(|f| f.load(Ordering::SeqCst))
        .unwrap_or(false)
}

#[tauri::command]
pub async fn send_request(
    state: State<'_, AppState>,
    input: SendRequestInput,
) -> Result<HttpResponse, String> {
    let req_id = input.request_id;
    let cancel_flag = req_id.map(|rid| {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = state.cancels.lock() {
            map.insert(rid, flag.clone());
        }
        flag
    });
    let result = send_request_inner(&state, &input, cancel_flag).await;
    if let Some(rid) = req_id {
        if let Ok(mut map) = state.cancels.lock() {
            map.remove(&rid);
        }
    }
    result
}

async fn send_request_inner(
    state: &State<'_, AppState>,
    input: &SendRequestInput,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<HttpResponse, String> {
    let start = Instant::now();

    // 核心发送流程：成功返回响应与最终地址，失败返回错误信息。
    let core: Result<(HttpResponse, String), String> = async {
        let opts = input.options.clone().unwrap_or(RequestOptions {
            timeout_secs: None,
            follow_redirects: None,
            proxy: None,
            accept_invalid_certs: None,
        });
        let timeout_secs = opts.timeout_secs.unwrap_or(30).clamp(1, 600);
        let follow = opts.follow_redirects.unwrap_or(true);
        let mut cb = reqwest::Client::builder()
            .timeout(Duration::from_secs(timeout_secs))
            .redirect(reqwest::redirect::Policy::none());
        if let Some(proxy) = opts
            .proxy
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let p = reqwest::Proxy::all(proxy).map_err(|e| format!("代理地址无效：{}", e))?;
            cb = cb.proxy(p);
        }
        if opts.accept_invalid_certs.unwrap_or(false) {
            cb = cb.danger_accept_invalid_certs(true);
        }
        let client = cb.build().map_err(|e| e.to_string())?;

        let mut method = reqwest::Method::from_bytes(input.method.to_uppercase().as_bytes())
            .map_err(|e| e.to_string())?;
        let start_url =
            reqwest::Url::parse(&input.url).map_err(|e| format!("请求地址无效：{}", e))?;

        let is_multipart = input.body_type == "form-data";
        let manual_keys: std::collections::HashSet<String> = input
            .headers
            .iter()
            .map(|(k, _)| k.to_lowercase())
            .collect();

        // 组装请求头（multipart 时跳过手动 Content-Type，让边界自动生成）
        let mut headers: Vec<(String, String)> = input
            .headers
            .iter()
            .filter(|(k, _)| !(is_multipart && k.eq_ignore_ascii_case("content-type")))
            .cloned()
            .collect();

        let mut body_bytes: Option<Vec<u8>> = None;
        if is_multipart {
            let fields = input.form_data.clone().unwrap_or_default();
            let (bytes, boundary) = build_multipart(&fields, now_millis())?;
            headers.push((
                "Content-Type".to_string(),
                format!("multipart/form-data; boundary={}", boundary),
            ));
            body_bytes = Some(bytes);
        } else {
            let has_body = input.body.as_deref().map(|b| !b.is_empty()).unwrap_or(false);
            if has_body {
                if let Some(ct) = default_content_type(&input.body_type) {
                    if !manual_keys.contains("content-type") {
                        headers.push(("Content-Type".to_string(), ct.to_string()));
                    }
                }
                body_bytes = input.body.clone().map(|b| b.into_bytes());
            }
        }
        let manual_cookie = manual_keys.contains("cookie");

        let mut url = start_url;
        let mut hops = 0usize;
        let resp = loop {
            if is_cancelled(&cancel) {
                return Err("请求已取消".into());
            }
            let mut req = client.request(method.clone(), url.clone());
            for (k, v) in &headers {
                req = req.header(k, v);
            }
            if !manual_cookie {
                if let Some(host) = url.host_str() {
                    if let Some(cookie) = cookie_header_for(state, host) {
                        req = req.header("Cookie", cookie);
                    }
                }
            }
            if let Some(b) = &body_bytes {
                req = req.body(b.clone());
            }
            let resp = tokio::select! {
                r = req.send() => r.map_err(|e| e.to_string())?,
                _ = wait_cancelled(cancel.clone()) => return Err("请求已取消".into()),
            };
            if let Some(host) = url.host_str() {
                for v in resp.headers().get_all("set-cookie").iter() {
                    if let Ok(s) = v.to_str() {
                        store_set_cookie(state, host, s);
                    }
                }
            }
            if follow && resp.status().is_redirection() && hops < 10 {
                if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                    let next = url
                        .join(loc)
                        .map_err(|e| format!("重定向地址无效：{}", e))?;
                    let code = resp.status().as_u16();
                    if code == 303
                        || ((code == 301 || code == 302)
                            && method != reqwest::Method::GET
                            && method != reqwest::Method::HEAD)
                    {
                        method = reqwest::Method::GET;
                        body_bytes = None;
                        headers.retain(|(k, _)| {
                            !k.eq_ignore_ascii_case("content-type")
                                && !k.eq_ignore_ascii_case("content-length")
                        });
                    }
                    url = next;
                    hops += 1;
                    continue;
                }
            }
            break resp;
        };

        let t_head = Instant::now();
        let status = resp.status().as_u16();
        let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
        let headers_out = resp
            .headers()
            .iter()
            .map(|(k, v)| {
                (
                    k.to_string(),
                    v.to_str().unwrap_or("").to_string(),
                )
            })
            .collect::<Vec<_>>();
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let bytes = tokio::select! {
            r = resp.bytes() => r.map_err(|e| e.to_string())?,
            _ = wait_cancelled(cancel.clone()) => return Err("请求已取消".into()),
        };
        let duration_ms = start.elapsed().as_millis() as i64;
        let ttfb_ms = t_head.duration_since(start).as_millis() as i64;
        let body_ms = (duration_ms - ttfb_ms).max(0);
        let body_size = bytes.len();
        let is_binary = !is_textual_response(&content_type, &bytes);
        let body = if is_binary {
            base64_encode(&bytes)
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        let final_url = url.to_string();

        Ok((
            HttpResponse {
                status,
                status_text,
                headers: headers_out,
                body,
                is_binary,
                content_type,
                body_size,
                duration_ms,
                ttfb_ms,
                body_ms,
                final_url: final_url.clone(),
            },
            final_url,
        ))
    }
    .await;

    // 统一写入历史快照：成功保存响应快照，失败保存错误信息作为输出快照。
    if let Ok(conn) = state.conn.lock() {
        match &core {
            Ok((resp, final_url)) => {
                let headers_json =
                    serde_json::to_string(&resp.headers).unwrap_or_else(|_| "[]".to_string());
                let stored_body: String = if resp.is_binary {
                    String::new()
                } else {
                    resp.body.chars().take(500_000).collect()
                };
                record_history(
                    &conn,
                    input,
                    final_url,
                    Some(resp.status as i64),
                    &resp.status_text,
                    &headers_json,
                    &stored_body,
                    resp.is_binary,
                    &resp.content_type,
                    resp.body_size as i64,
                    resp.duration_ms,
                );
            }
            Err(msg) => {
                record_history(
                    &conn,
                    input,
                    &input.url,
                    None,
                    "请求失败",
                    "[]",
                    msg,
                    false,
                    "",
                    0,
                    start.elapsed().as_millis() as i64,
                );
            }
        }
    }

    core.map(|(resp, _)| resp)
}
/// 根据请求体类型推导默认的 Content-Type；未知类型返回 None（不主动设置）。
fn default_content_type(body_type: &str) -> Option<&'static str> {
    match body_type {
        "json" | "graphql" => Some("application/json"),
        "text" => Some("text/plain; charset=utf-8"),
        "form-data" => Some("multipart/form-data"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_digest_standard_vectors() {
        let hex = |v: Vec<u8>| v.iter().map(|b| format!("{:02x}", b)).collect::<String>();
        assert_eq!(hex(compute_digest("md5".into(), "abc".into()).unwrap()), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(hex(compute_digest("sha1".into(), "abc".into()).unwrap()), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(hex(compute_digest("sha256".into(), "abc".into()).unwrap()), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(compute_digest("md4".into(), "abc".into()).is_err());
    }

    #[test]
    fn content_type_by_body_type() {
        assert_eq!(default_content_type("json"), Some("application/json"));
        assert_eq!(default_content_type("graphql"), Some("application/json"));
        assert_eq!(default_content_type("text"), Some("text/plain; charset=utf-8"));
        assert_eq!(default_content_type("form-data"), Some("multipart/form-data"));
        assert_eq!(default_content_type("raw"), None);
        assert_eq!(default_content_type(""), None);
    }

    #[test]
    fn manual_content_type_is_tracked() {
        let headers = vec![("Content-Type".to_string(), "application/x-ndjson".to_string())];
        let keys: std::collections::HashSet<String> =
            headers.iter().map(|(k, _)| k.to_lowercase()).collect();
        assert!(keys.contains("content-type"));
    }

    #[test]
    fn base64_roundtrip() {
        for sample in [&b""[..], &b"a"[..], &b"ab"[..], &b"abc"[..], &b"hello world!"[..]] {
            let enc = base64_encode(sample);
            let dec = base64_decode(&enc).unwrap();
            assert_eq!(dec, sample);
        }
        assert_eq!(base64_decode("data:text/plain;base64,aGk=").unwrap(), b"hi");
    }

    #[test]
    fn multipart_builds_fields_and_file() {
        let fields = vec![
            FormField {
                key: "name".into(),
                value: "restlite".into(),
                file_name: None,
                file_type: None,
                data_base64: None,
            },
            FormField {
                key: "avatar".into(),
                value: String::new(),
                file_name: Some("a.txt".into()),
                file_type: Some("text/plain".into()),
                data_base64: Some(base64_encode(b"hi!")),
            },
        ];
        let (body, boundary) = build_multipart(&fields, 1).unwrap();
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains(&format!("--{}\r\n", boundary)));
        assert!(text.contains("name=\"name\"\r\n\r\nrestlite\r\n"));
        assert!(text.contains("filename=\"a.txt\""));
        assert!(text.contains("Content-Type: text/plain\r\n\r\nhi!\r\n"));
        assert!(text.ends_with(&format!("--{}--\r\n", boundary)));
    }

    #[test]
    fn textual_detection() {
        assert!(is_textual_response("application/json", b"{\"a\":1}"));
        assert!(is_textual_response("", b"hello"));
        assert!(!is_textual_response("image/png", b"\x89PNG"));
        assert!(!is_textual_response("", b"\x89PNG"));
        assert!(!is_textual_response("application/octet-stream", b"abc"));
    }

    #[test]
    fn save_response_file_roundtrip_and_no_overwrite() {
        use std::fs;
        let sample = b"unit-test-bytes-0123456789";
        let enc = base64_encode(sample);
        let p1 = save_response_file("restlite-unit-tmp.bin".to_string(), enc.clone()).unwrap();
        assert_eq!(fs::read(&p1).unwrap(), sample);
        // 同名再次保存不应覆盖已有文件，应生成新文件
        let p2 = save_response_file("restlite-unit-tmp.bin".to_string(), enc).unwrap();
        assert_ne!(p1, p2);
        assert_eq!(fs::read(&p2).unwrap(), sample);
        let _ = fs::remove_file(&p1);
        let _ = fs::remove_file(&p2);
    }
}