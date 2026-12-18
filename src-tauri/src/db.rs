use std::path::PathBuf;

use rusqlite::Connection;

/// 打开（必要时创建）SQLite 数据库，返回连接。
/// 数据库文件放在系统数据目录下的 restlite/restlite.db。
pub fn open_db() -> Connection {
    let dir = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("restlite");
    std::fs::create_dir_all(&dir).ok();

    let path = dir.join("restlite.db");
    let conn = Connection::open(path).expect("open sqlite database failed");
    conn.execute_batch(SCHEMA).expect("init sqlite schema failed");
    // 老版本数据库迁移：补充 extracts / asserts 两列（已存在则忽略错误）
    let _ = conn.execute(
        "ALTER TABLE saved_requests ADD COLUMN extracts TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE saved_requests ADD COLUMN asserts TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE saved_requests ADD COLUMN pre_script TEXT NOT NULL DEFAULT ''",
        [],
    );
    // 历史记录附带当次响应快照（旧库逐列补齐）
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_status_text TEXT NOT NULL DEFAULT ''",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_headers TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_body TEXT NOT NULL DEFAULT ''",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_is_binary INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_content_type TEXT NOT NULL DEFAULT ''",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_body_size INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE history ADD COLUMN response_saved INTEGER NOT NULL DEFAULT 0",
        [],
    );
    conn
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    method TEXT NOT NULL,
    url TEXT NOT NULL,
    headers TEXT NOT NULL DEFAULT '[]',
    params TEXT NOT NULL DEFAULT '[]',
    body TEXT NOT NULL DEFAULT '',
    body_type TEXT NOT NULL DEFAULT 'raw',
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    extracts TEXT NOT NULL DEFAULT '[]',
    asserts TEXT NOT NULL DEFAULT '[]',
    pre_script TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    method TEXT NOT NULL,
    url TEXT NOT NULL,
    status_code INTEGER,
    duration_ms INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    response_status_text TEXT NOT NULL DEFAULT '',
    response_headers TEXT NOT NULL DEFAULT '[]',
    response_body TEXT NOT NULL DEFAULT '',
    response_is_binary INTEGER NOT NULL DEFAULT 0,
    response_content_type TEXT NOT NULL DEFAULT '',
    response_body_size INTEGER NOT NULL DEFAULT 0,
    response_saved INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS response_examples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT 'GET',
    url TEXT NOT NULL DEFAULT '',
    status INTEGER NOT NULL DEFAULT 0,
    status_text TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    headers TEXT NOT NULL DEFAULT '[]',
    body TEXT NOT NULL DEFAULT '',
    is_binary INTEGER NOT NULL DEFAULT 0,
    content_type TEXT NOT NULL DEFAULT '',
    body_size INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
"#;
