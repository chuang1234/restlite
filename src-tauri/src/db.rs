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
    let _ = conn.execute(
        "ALTER TABLE saved_requests ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE saved_requests ADD COLUMN sign_config TEXT NOT NULL DEFAULT ''",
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
    tags TEXT NOT NULL DEFAULT '[]',
    sign_config TEXT NOT NULL DEFAULT '',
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

CREATE TABLE IF NOT EXISTS cookies (
    host TEXT NOT NULL,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (host, name)
);
"#;

/// 从数据库读取已持久化的 Cookies。
pub fn load_cookies(conn: &Connection) -> Vec<(String, String, String)> {
    let mut stmt = conn
        .prepare("SELECT host, name, value FROM cookies ORDER BY updated_at ASC")
        .expect("prepare load_cookies failed");
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .expect("query cookies failed");
    let mut out = Vec::new();
    for r in rows.flatten() {
        out.push(r);
    }
    out
}

/// 写入（插入或更新）一条 Cookie。
pub fn upsert_cookie(conn: &Connection, host: &str, name: &str, value: &str) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let _ = conn.execute(
        "INSERT INTO cookies (host, name, value, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(host, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        (host, name, value, now),
    );
}

/// 删除一条 Cookie。
pub fn delete_cookie_db(conn: &Connection, host: &str, name: &str) {
    let _ = conn.execute("DELETE FROM cookies WHERE host = ?1 AND name = ?2", (host, name));
}

/// 清空全部 Cookie。
pub fn clear_cookies_db(conn: &Connection) {
    let _ = conn.execute("DELETE FROM cookies", []);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_persist_roundtrip() {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(SCHEMA).expect("init schema");

        upsert_cookie(&conn, "a.com", "SID", "abc123");
        upsert_cookie(&conn, "a.com", "TOKEN", "xyz");
        // 同 host+name 重复写入应覆盖而不是追加。
        upsert_cookie(&conn, "a.com", "SID", "updated");

        let loaded = load_cookies(&conn);
        assert_eq!(loaded.len(), 2);
        let sid = loaded.iter().find(|(h, n, _)| h == "a.com" && n == "SID").unwrap();
        assert_eq!(sid.2, "updated");

        delete_cookie_db(&conn, "a.com", "TOKEN");
        assert_eq!(load_cookies(&conn).len(), 1);

        clear_cookies_db(&conn);
        assert_eq!(load_cookies(&conn).len(), 0);
    }

    #[test]
    fn saved_tags_roundtrip() {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(SCHEMA).expect("init schema");
        let now = 1_700_000_000_000i64;
        conn
            .execute(
                "INSERT INTO saved_requests (name, method, url, headers, params, body, body_type, is_favorite, extracts, asserts, pre_script, tags, created_at, updated_at)
                 VALUES (?1, 'GET', 'https://example.com', '[]', '[]', '', 'raw', 0, '[]', '[]', '', ?2, ?3, ?3)",
                ("测试请求", "[\"登录\",\"冒烟\"]", now),
            )
            .expect("insert saved request");
        let tags: String = conn
            .query_row("SELECT tags FROM saved_requests", [], |row| row.get(0))
            .expect("read tags");
        assert_eq!(tags, "[\"登录\",\"冒烟\"]");
    }
}
