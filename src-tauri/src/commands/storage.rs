use chrono::Utc;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::State;

pub struct DbState(pub Mutex<Connection>);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRecord {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub enabled: bool,
    pub config_json: String,
    pub secret_ref: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAccountInput {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub enabled: bool,
    pub config_json: String,
    pub secret_ref: Option<String>,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRecord {
    pub id: i64,
    pub account_id: String,
    pub fetched_at: String,
    pub status: String,
    pub kind: String,
    pub payload_json: String,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertSnapshotInput {
    pub account_id: String,
    pub fetched_at: Option<String>,
    pub status: String,
    pub kind: String,
    pub payload_json: String,
    pub error_message: Option<String>,
}

pub fn init_database(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
    }
    let conn = Connection::open(db_path).map_err(|e| format!("打开 SQLite 失败: {e}"))?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS accounts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            config_json TEXT NOT NULL DEFAULT '{}',
            secret_ref TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT NOT NULL,
            fetched_at TEXT NOT NULL,
            status TEXT NOT NULL,
            kind TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}',
            error_message TEXT,
            FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_snapshots_account_time
            ON snapshots (account_id, fetched_at DESC);

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        ",
    )
    .map_err(|e| format!("初始化数据库表结构失败: {e}"))?;

    Ok(conn)
}

#[tauri::command]
pub fn db_list_accounts(state: State<'_, DbState>) -> Result<Vec<AccountRecord>, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, provider_id, enabled, config_json, secret_ref, sort_order, created_at, updated_at
             FROM accounts
             ORDER BY sort_order ASC, created_at ASC",
        )
        .map_err(|e| format!("查询账号失败: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(AccountRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                provider_id: row.get(2)?,
                enabled: row.get::<_, i64>(3)? != 0,
                config_json: row.get(4)?,
                secret_ref: row.get(5)?,
                sort_order: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })
        .map_err(|e| format!("读取账号列表失败: {e}"))?;

    let mut result = Vec::new();
    for item in rows {
        result.push(item.map_err(|e| format!("解析账号记录失败: {e}"))?);
    }
    Ok(result)
}

#[tauri::command]
pub fn db_upsert_account(
    state: State<'_, DbState>,
    input: UpsertAccountInput,
) -> Result<AccountRecord, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let now = Utc::now().to_rfc3339();
    let enabled_int = if input.enabled { 1 } else { 0 };

    conn.execute(
        "INSERT INTO accounts (id, name, provider_id, enabled, config_json, secret_ref, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            provider_id = excluded.provider_id,
            enabled = excluded.enabled,
            config_json = excluded.config_json,
            secret_ref = excluded.secret_ref,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at",
        params![
            input.id,
            input.name,
            input.provider_id,
            enabled_int,
            input.config_json,
            input.secret_ref,
            input.sort_order,
            now,
            now,
        ],
    )
    .map_err(|e| format!("保存账号失败: {e}"))?;

    let mut stmt = conn
        .prepare(
            "SELECT id, name, provider_id, enabled, config_json, secret_ref, sort_order, created_at, updated_at
             FROM accounts WHERE id = ?1",
        )
        .map_err(|e| format!("回查账号失败: {e}"))?;

    stmt.query_row(params![input.id], |row| {
        Ok(AccountRecord {
            id: row.get(0)?,
            name: row.get(1)?,
            provider_id: row.get(2)?,
            enabled: row.get::<_, i64>(3)? != 0,
            config_json: row.get(4)?,
            secret_ref: row.get(5)?,
            sort_order: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
        })
    })
    .map_err(|e| format!("读取已保存账号失败: {e}"))
}

#[tauri::command]
pub fn db_delete_account(state: State<'_, DbState>, id: String) -> Result<(), String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    conn.execute("DELETE FROM snapshots WHERE account_id = ?1", params![id])
        .map_err(|e| format!("清理历史快照失败: {e}"))?;
    conn.execute("DELETE FROM accounts WHERE id = ?1", params![id])
        .map_err(|e| format!("删除账号失败: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn db_insert_snapshot(
    state: State<'_, DbState>,
    input: InsertSnapshotInput,
) -> Result<SnapshotRecord, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let fetched_at = input.fetched_at.unwrap_or_else(|| Utc::now().to_rfc3339());

    conn.execute(
        "INSERT INTO snapshots (account_id, fetched_at, status, kind, payload_json, error_message)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            input.account_id,
            fetched_at,
            input.status,
            input.kind,
            input.payload_json,
            input.error_message,
        ],
    )
    .map_err(|e| format!("写入快照失败: {e}"))?;

    let id = conn.last_insert_rowid();
    Ok(SnapshotRecord {
        id,
        account_id: input.account_id,
        fetched_at,
        status: input.status,
        kind: input.kind,
        payload_json: input.payload_json,
        error_message: input.error_message,
    })
}

#[tauri::command]
pub fn db_list_latest_snapshots(state: State<'_, DbState>) -> Result<Vec<SnapshotRecord>, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.account_id, s.fetched_at, s.status, s.kind, s.payload_json, s.error_message
             FROM snapshots s
             INNER JOIN (
                 SELECT account_id, MAX(id) AS max_id
                 FROM snapshots
                 GROUP BY account_id
             ) latest ON s.id = latest.max_id",
        )
        .map_err(|e| format!("查询最新快照失败: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(SnapshotRecord {
                id: row.get(0)?,
                account_id: row.get(1)?,
                fetched_at: row.get(2)?,
                status: row.get(3)?,
                kind: row.get(4)?,
                payload_json: row.get(5)?,
                error_message: row.get(6)?,
            })
        })
        .map_err(|e| format!("读取最新快照失败: {e}"))?;

    let mut result = Vec::new();
    for item in rows {
        result.push(item.map_err(|e| format!("解析快照失败: {e}"))?);
    }
    Ok(result)
}

#[tauri::command]
pub fn db_list_account_history(
    state: State<'_, DbState>,
    account_id: String,
    limit: Option<i64>,
) -> Result<Vec<SnapshotRecord>, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let cap = limit.unwrap_or(120).clamp(1, 1000);
    let mut stmt = conn
        .prepare(
            "SELECT id, account_id, fetched_at, status, kind, payload_json, error_message
             FROM snapshots
             WHERE account_id = ?1
             ORDER BY id DESC
             LIMIT ?2",
        )
        .map_err(|e| format!("查询历史快照失败: {e}"))?;

    let rows = stmt
        .query_map(params![account_id, cap], |row| {
            Ok(SnapshotRecord {
                id: row.get(0)?,
                account_id: row.get(1)?,
                fetched_at: row.get(2)?,
                status: row.get(3)?,
                kind: row.get(4)?,
                payload_json: row.get(5)?,
                error_message: row.get(6)?,
            })
        })
        .map_err(|e| format!("读取历史快照失败: {e}"))?;

    let mut result = Vec::new();
    for item in rows {
        result.push(item.map_err(|e| format!("解析历史快照失败: {e}"))?);
    }
    result.reverse();
    Ok(result)
}

#[tauri::command]
pub fn db_get_setting(state: State<'_, DbState>, key: String) -> Result<Option<String>, String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let mut stmt = conn
        .prepare("SELECT value_json FROM settings WHERE key = ?1")
        .map_err(|e| format!("查询配置失败: {e}"))?;

    match stmt.query_row(params![key], |row| row.get::<_, String>(0)) {
        Ok(val) => Ok(Some(val)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("读取配置失败: {e}")),
    }
}

#[tauri::command]
pub fn db_set_setting(
    state: State<'_, DbState>,
    key: String,
    value_json: String,
) -> Result<(), String> {
    let conn = state.0.lock().map_err(|_| "数据库锁异常".to_string())?;
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO settings (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at",
        params![key, value_json, now],
    )
    .map_err(|e| format!("保存配置失败: {e}"))?;
    Ok(())
}
