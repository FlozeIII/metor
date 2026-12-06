use keyring::Entry;

const SERVICE_NAME: &str = "dev.metor.app";

pub fn read_secret_internal(key: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("初始化凭据项失败: {e}"))?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取系统凭据失败: {e}")),
    }
}

#[tauri::command]
pub fn secret_set(key: String, value: String) -> Result<(), String> {
    if key.trim().is_empty() {
        return Err("凭据键名不能为空".to_string());
    }
    let entry = Entry::new(SERVICE_NAME, &key).map_err(|e| format!("初始化凭据项失败: {e}"))?;
    entry
        .set_password(&value)
        .map_err(|e| format!("写入系统凭据失败: {e}"))
}

#[tauri::command]
pub fn secret_get(key: String) -> Result<Option<String>, String> {
    read_secret_internal(&key)
}

#[tauri::command]
pub fn secret_exists(key: String) -> Result<bool, String> {
    Ok(read_secret_internal(&key)?.is_some())
}

#[tauri::command]
pub fn secret_delete(key: String) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, &key).map_err(|e| format!("初始化凭据项失败: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除系统凭据失败: {e}")),
    }
}
