//! PearUI 顶栏融合、`metor://` 协议接管与单实例 IPC。
//!
//! 本模块刻意保持零新增依赖：
//! - Windows 注册表统一走 `reg.exe`（与 `autostart.rs` 一致）；
//! - 进程清理 / 注册表 Run 项查询走系统自带 PowerShell；
//! - 单实例唤醒使用 `std::net` 的本地回环 TCP + 随机 Token；
//! - 鼠标坐标通过极简 Win32 FFI 读取。
//!
//! 所有对 PearUI 官方控件目录的写入都遵循 Issue #73 / v1.6.8 的约束，
//! 并保证文件体积远低于 16 KB 硬上限。

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 串行化 `metor.json` 的写入与清理，避免并发刷新写坏 `.tmp` 或关闭后旧请求回写。
static WIDGET_WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn widget_lock() -> &'static Mutex<()> {
    WIDGET_WRITE_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::process::Command;

/// Windows 下创建子进程时不弹出控制台黑框。
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
const PROTOCOL_CLASS_KEY: &str = r"HKCU\Software\Classes\metor";
#[cfg(target_os = "windows")]
const PROTOCOL_COMMAND_KEY: &str = r"HKCU\Software\Classes\metor\shell\open\command";
#[cfg(target_os = "windows")]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

const WIDGET_FILE_NAME: &str = "metor.json";
const WIDGET_TMP_NAME: &str = "metor.json.tmp";
const WIDGET_ID: &str = "metor";
const WIDGET_DEFAULT_TEXT: &str = "Metor";
const WIDGET_DEFAULT_CLICK: &str = "metor://toggle";
const MAX_WIDGET_TEXT_CHARS: usize = 40;
const MAX_WIDGET_TOOLTIP_CHARS: usize = 2800;
/// PearUI 官方硬上限为 16 KB，这里留 1 KB 余量。
const MAX_WIDGET_BYTES: usize = 15_000;

const IPC_FILE_NAME: &str = "metor-ipc.json";
const IPC_TMP_NAME: &str = "metor-ipc.json.tmp";
const IPC_ACTIONS: [&str; 3] = ["toggle", "open", "refresh"];

/// PearUI 融合状态，字段与前端 `PearuiStatus` 一一对应。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PearuiStatus {
    pub pearui_detected: bool,
    pub widgets_dir: String,
    pub protocol_registered: bool,
    pub legacy_bridge_detected: bool,
}

/// 前端推送的 PearUI 顶栏控件内容。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PearuiWidgetPayload {
    pub text: String,
    pub tooltip: String,
    pub status: String,
    pub on_click_command: String,
}

/// 本地 IPC 握手信息，写入 `metor-ipc.json`。
#[derive(Debug, Serialize, Deserialize)]
struct IpcHandshake {
    port: u16,
    token: String,
    pid: u32,
}

/// `%LOCALAPPDATA%\PearUI`。
fn pearui_root_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|dir| dir.join("PearUI"))
}

/// `%LOCALAPPDATA%\PearUI\widgets`。
pub fn pearui_widgets_dir() -> Option<PathBuf> {
    pearui_root_dir().map(|dir| dir.join("widgets"))
}

/// PearUI 是否已安装（存在根目录 `%LOCALAPPDATA%\PearUI`）。
pub fn is_pearui_installed() -> bool {
    pearui_root_dir().map(|root| root.is_dir()).unwrap_or(false)
}

/// `metor://` 协议当前是否指向本程序的 `metor.exe`（UTF-8 读取，支持中文路径并精确匹配引号包裹路径）。
pub fn is_protocol_registered_to_self() -> bool {
    #[cfg(target_os = "windows")]
    {
        let exe = match std::env::current_exe() {
            Ok(path) => path,
            Err(_) => return false,
        };
        const READ_SCRIPT: &str = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $v = (Get-ItemProperty -LiteralPath 'Registry::HKCU\Software\Classes\metor\shell\open\command' -ErrorAction SilentlyContinue).'(default)'; if ($v) { Write-Output $v }"#;
        let output = match Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", READ_SCRIPT])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(output) => output,
            Err(_) => return false,
        };
        if !output.status.success() {
            return false;
        }
        let text = String::from_utf8_lossy(&output.stdout)
            .trim()
            .to_ascii_lowercase();
        if text.is_empty() || text.contains("metor-open.pyw") {
            return false;
        }
        let exe_quoted = format!("\"{}\"", exe.to_string_lossy().to_ascii_lowercase());
        text.starts_with(&exe_quoted)
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// widgets 目录中是否还残留旧版 Python 外挂桥接脚本。
pub fn has_legacy_bridge(widgets_dir: &Path) -> bool {
    widgets_dir.join("metor-bridge.py").exists() || widgets_dir.join("metor-open.pyw").exists()
}

fn pearui_get_status_blocking() -> PearuiStatus {
    let widgets_dir = pearui_widgets_dir();
    let legacy_bridge_detected = widgets_dir
        .as_deref()
        .map(has_legacy_bridge)
        .unwrap_or(false);

    PearuiStatus {
        pearui_detected: is_pearui_installed(),
        widgets_dir: widgets_dir
            .as_ref()
            .map(|dir| dir.display().to_string())
            .unwrap_or_default(),
        protocol_registered: is_protocol_registered_to_self(),
        legacy_bridge_detected,
    }
}

/// 查询 PearUI 融合状态（放到阻塞线程池，避免阻塞主线程）。
#[tauri::command]
pub async fn pearui_get_status() -> Result<PearuiStatus, String> {
    tokio::task::spawn_blocking(pearui_get_status_blocking)
        .await
        .map_err(|err| format!("查询 PearUI 状态异常：{err}"))
}

fn sanitize_widget_text(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch == '\r' || ch == '\n' { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    let limited: String = trimmed.chars().take(MAX_WIDGET_TEXT_CHARS).collect();
    if limited.trim().is_empty() {
        WIDGET_DEFAULT_TEXT.to_string()
    } else {
        limited
    }
}

fn sanitize_widget_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "warn" => "warn",
        "error" => "error",
        _ => "ok",
    }
}

/// 只放行官方白名单内的 `metor://` 动作，且拒绝空白 / 引号。
fn sanitize_widget_click(raw: &str) -> &'static str {
    let candidate = raw.trim();
    if !candidate.to_ascii_lowercase().starts_with("metor://") {
        return WIDGET_DEFAULT_CLICK;
    }
    if candidate
        .chars()
        .any(|ch| ch.is_whitespace() || ch == '"' || ch == '\'')
    {
        return WIDGET_DEFAULT_CLICK;
    }
    match candidate.to_ascii_lowercase().as_str() {
        "metor://open" => "metor://open",
        "metor://refresh" => "metor://refresh",
        "metor://toggle" => "metor://toggle",
        _ => WIDGET_DEFAULT_CLICK,
    }
}

fn sanitize_widget_tooltip(raw: &str) -> String {
    raw.chars().take(MAX_WIDGET_TOOLTIP_CHARS).collect()
}

fn serialize_widget(text: &str, tooltip: &str, status: &str, on_click: &str) -> Vec<u8> {
    let value = serde_json::json!({
        "id": WIDGET_ID,
        "text": text,
        "tooltip": tooltip,
        "status": status,
        "onClickCommand": on_click,
    });
    serde_json::to_vec(&value).unwrap_or_else(|_| {
        br#"{"id":"metor","text":"Metor","tooltip":"","status":"ok","onClickCommand":"metor://toggle"}"#
            .to_vec()
    })
}

/// 组装最终 JSON 字节，确保不超过 PearUI 16 KB 硬上限。
fn build_widget_bytes(payload: &PearuiWidgetPayload) -> Vec<u8> {
    let mut text = sanitize_widget_text(&payload.text);
    let mut tooltip = sanitize_widget_tooltip(&payload.tooltip);
    let status = sanitize_widget_status(&payload.status);
    let on_click = sanitize_widget_click(&payload.on_click_command);

    let mut bytes = serialize_widget(&text, &tooltip, status, on_click);

    // 控制字符经 JSON 转义后可能膨胀到每字符 6 字节；按需继续收缩 tooltip。
    while bytes.len() > MAX_WIDGET_BYTES && !tooltip.is_empty() {
        let remaining = tooltip.chars().count();
        let remove_at_least = ((bytes.len() - MAX_WIDGET_BYTES) / 4).max(16);
        let keep = remaining.saturating_sub(remove_at_least.min(remaining));
        tooltip = tooltip.chars().take(keep).collect();
        bytes = serialize_widget(&text, &tooltip, status, on_click);
    }

    // 理论上不会走到这里；保留兜底，绝不写出超过限制的文件。
    while bytes.len() > MAX_WIDGET_BYTES && !text.is_empty() {
        let remaining = text.chars().count();
        text = text.chars().take(remaining.saturating_sub(1)).collect();
        bytes = serialize_widget(&text, &tooltip, status, on_click);
    }

    bytes
}

/// 先写临时文件再替换目标文件；Windows 短暂占用时重试，最后回退直接写入。
fn write_atomic(target: &Path, tmp: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    fs::write(tmp, bytes).map_err(|err| format!("写入{label}临时文件失败: {err}"))?;

    let mut rename_error: Option<std::io::Error> = None;
    // 首次尝试 + 最多 3 次重试，防止 PearUI 短暂占用目标文件。
    for attempt in 0..4 {
        match fs::rename(tmp, target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                rename_error = Some(err);
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(30));
                }
            }
        }
    }

    match fs::write(target, bytes) {
        Ok(()) => {
            let _ = fs::remove_file(tmp);
            Ok(())
        }
        Err(direct_error) => {
            let _ = fs::remove_file(tmp);
            let rename_detail = rename_error
                .map(|err| err.to_string())
                .unwrap_or_else(|| "未知错误".to_string());
            Err(format!(
                "写入{label}失败：重命名错误（{rename_detail}），直接写入错误（{direct_error}）"
            ))
        }
    }
}

fn pearui_sync_widget_blocking(payload: PearuiWidgetPayload) -> Result<bool, String> {
    let _guard = widget_lock()
        .lock()
        .map_err(|_| "PearUI 写入锁异常".to_string())?;
    let Some(root) = pearui_root_dir() else {
        return Ok(false);
    };
    // 用户没装 PearUI 时不擅自创建 %LOCALAPPDATA%\PearUI。
    if !root.is_dir() {
        return Ok(false);
    }

    let widgets_dir = root.join("widgets");
    fs::create_dir_all(&widgets_dir).map_err(|err| format!("创建 PearUI widgets 目录失败: {err}"))?;

    let bytes = build_widget_bytes(&payload);
    let target = widgets_dir.join(WIDGET_FILE_NAME);
    let tmp = widgets_dir.join(WIDGET_TMP_NAME);
    write_atomic(&target, &tmp, &bytes, "PearUI 控件")?;
    Ok(true)
}

/// 原子同步顶栏控件到 `%LOCALAPPDATA%\PearUI\widgets\metor.json`（加锁串行化 + 异步执行）。
#[tauri::command]
pub async fn pearui_sync_widget(payload: PearuiWidgetPayload) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || pearui_sync_widget_blocking(payload))
        .await
        .map_err(|err| format!("同步 PearUI 控件任务异常：{err}"))?
}

/// 删除 `metor.json`；供退出流程直接调用，仅碰这一个文件。
pub fn clear_pearui_widget_file() {
    let _guard = widget_lock().lock().ok();
    let Some(widgets_dir) = pearui_widgets_dir() else {
        return;
    };
    let _ = fs::remove_file(widgets_dir.join(WIDGET_FILE_NAME));
}

#[tauri::command]
pub async fn pearui_clear_widget() -> Result<(), String> {
    tokio::task::spawn_blocking(clear_pearui_widget_file)
        .await
        .map_err(|err| format!("清理 PearUI 控件异常：{err}"))
}

#[cfg(target_os = "windows")]
fn run_reg(args: &[&str]) -> Result<(), String> {
    let output = Command::new("reg")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|err| format!("执行注册表命令失败: {err}"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = if stderr.trim().is_empty() {
        stdout.trim().to_string()
    } else {
        stderr.trim().to_string()
    };
    Err(format!(
        "注册表操作失败（reg {}）：{}",
        args.first().copied().unwrap_or(""),
        detail
    ))
}

fn pearui_register_protocol_blocking(enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            run_reg(&[
                "add",
                PROTOCOL_CLASS_KEY,
                "/ve",
                "/t",
                "REG_SZ",
                "/d",
                "URL:Metor Protocol",
                "/f",
            ])?;
            run_reg(&[
                "add",
                PROTOCOL_CLASS_KEY,
                "/v",
                "URL Protocol",
                "/t",
                "REG_SZ",
                "/d",
                "",
                "/f",
            ])?;
            let exe =
                std::env::current_exe().map_err(|err| format!("获取程序路径失败: {err}"))?;
            let command = format!("\"{}\" \"%1\"", exe.display());
            run_reg(&[
                "add",
                PROTOCOL_COMMAND_KEY,
                "/ve",
                "/t",
                "REG_SZ",
                "/d",
                command.as_str(),
                "/f",
            ])?;
            Ok(true)
        } else {
            // 键不存在时 reg 也会返回非零，同样视为已注销。
            let _ = run_reg(&["delete", PROTOCOL_CLASS_KEY, "/f"]);
            Ok(false)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Err("当前仅支持 Windows 的 metor:// 协议注册".to_string())
    }
}

/// 注册 / 注销 `metor://` 协议（HKCU，无需管理员权限，异步执行不阻塞主线程）。
#[tauri::command]
pub async fn pearui_register_protocol(enabled: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || pearui_register_protocol_blocking(enabled))
        .await
        .map_err(|err| format!("注册 metor:// 协议异常：{err}"))?
}

/// 启动时静默确保协议指向当前 `metor.exe`（升级换目录后自动修正）。
pub fn ensure_protocol_registered_silent() {
    if !is_protocol_registered_to_self() {
        let _ = pearui_register_protocol_blocking(true);
    }
}

#[cfg(target_os = "windows")]
fn terminate_legacy_bridge_processes() -> usize {
    // 严格匹配 python/pythonw/py/pyw 且命令行指向 PearUI\widgets\metor-bridge.py，绝不误杀无关 Python 进程。
    const SCRIPT: &str = r#"$ids = @(); Get-CimInstance Win32_Process | Where-Object { ($_.Name -ieq 'python.exe' -or $_.Name -ieq 'pythonw.exe' -or $_.Name -ieq 'py.exe' -or $_.Name -ieq 'pyw.exe') -and $_.CommandLine -and ($_.CommandLine -like '*PearUI*widgets*metor-bridge.py*') } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; $ids += $_.ProcessId } catch {} }; if ($ids.Count -gt 0) { Write-Output ('KILLED ' + ($ids -join ',')) } else { Write-Output 'NONE' }"#;

    let output = match Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(output) => output,
        Err(_) => return 0,
    };
    if !output.status.success() {
        return 0;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout = stdout.trim();
    match stdout.strip_prefix("KILLED ") {
        Some(list) => list
            .split(',')
            .filter(|part| !part.trim().is_empty())
            .count(),
        None => 0,
    }
}

#[cfg(target_os = "windows")]
fn unique_backup_path(source: &Path) -> PathBuf {
    let base = source.with_extension(
        source
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| format!("{ext}.bak"))
            .unwrap_or_else(|| "bak".to_string()),
    );
    if !base.exists() {
        return base;
    }

    let file_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("metor-bridge");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let mut candidate = source.with_file_name(format!("{file_name}.bak-{stamp}"));
    let mut counter = 1u32;
    while candidate.exists() && counter < 1000 {
        candidate = source.with_file_name(format!("{file_name}.bak-{stamp}-{counter}"));
        counter += 1;
    }
    candidate
}

#[cfg(target_os = "windows")]
fn backup_legacy_bridge_files() -> usize {
    let Some(widgets_dir) = pearui_widgets_dir() else {
        return 0;
    };
    let mut backups = 0usize;
    for file_name in ["metor-bridge.py", "metor-open.pyw"] {
        let source = widgets_dir.join(file_name);
        if !source.is_file() {
            continue;
        }
        let destination = unique_backup_path(&source);
        if fs::rename(&source, &destination).is_ok() {
            backups += 1;
        }
    }
    backups
}

#[cfg(target_os = "windows")]
fn registry_value_name_from_line(line: &str) -> Option<String> {
    let upper = line.to_ascii_uppercase();
    let type_pos = upper.find("REG_")?;
    let name = line[..type_pos].trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

#[cfg(target_os = "windows")]
fn remove_legacy_autostart_entries() -> usize {
    let output = match Command::new("reg")
        .args(["query", RUN_KEY])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return 0,
    };

    let text = String::from_utf8_lossy(&output.stdout);
    let mut removed = 0usize;
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("metor-bridge.py") && !lower.contains("metor-open.pyw") {
            continue;
        }
        let Some(value_name) = registry_value_name_from_line(line) else {
            continue;
        };
        let deleted = Command::new("reg")
            .args(["delete", RUN_KEY, "/v", value_name.as_str(), "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|result| result.status.success())
            .unwrap_or(false);
        if deleted {
            removed += 1;
        }
    }
    removed
}

#[cfg(target_os = "windows")]
fn disable_legacy_bridge_blocking() -> Result<String, String> {
    let killed_count = terminate_legacy_bridge_processes();
    let backups = backup_legacy_bridge_files();
    let removed_autostart = remove_legacy_autostart_entries();

    pearui_register_protocol_blocking(true)
        .map_err(|err| format!("旧版桥接已停用，但接管 metor:// 协议失败：{err}"))?;

    let mut details: Vec<String> = Vec::new();
    if backups > 0 {
        details.push(format!("已备份 {backups} 个旧脚本为 .bak"));
    }
    if removed_autostart > 0 {
        details.push(format!("已清理 {removed_autostart} 个旧自启项"));
    }
    if killed_count > 0 {
        details.push(format!("已结束 {killed_count} 个旧桥接进程"));
    }
    let detail = if details.is_empty() {
        "未发现旧版桥接残留".to_string()
    } else {
        details.join("，")
    };
    Ok(format!("已停用旧版桥接脚本（{detail}）并接管 metor:// 协议"))
}

#[cfg(not(target_os = "windows"))]
fn disable_legacy_bridge_blocking() -> Result<String, String> {
    Err("当前仅支持 Windows 的 PearUI 旧桥接清理".to_string())
}

/// 安全停用旧版 Python 外挂桥接，并把 `metor://` 协议接管到当前程序。
#[tauri::command]
pub async fn pearui_disable_legacy_bridge() -> Result<String, String> {
    tokio::task::spawn_blocking(disable_legacy_bridge_blocking)
        .await
        .map_err(|err| format!("停用旧版桥接任务异常：{err}"))?
}

/// 打开一个可见的 PowerShell 窗口，执行阿里云百炼官方登录命令。
///
/// 参数完全硬编码，绝不接受前端传入的命令内容。
#[tauri::command]
pub fn open_bailian_relogin_terminal() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let script = "Write-Host '正在打开阿里云百炼登录授权（完成后可关闭本窗口并回到 Metor 点刷新）...' -ForegroundColor Cyan; bl auth login --console";
        Command::new("powershell.exe")
            .args(["-NoExit", "-Command", script])
            .spawn()
            .map_err(|err| format!("无法打开百炼登录终端: {err}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("当前仅支持 Windows 的百炼 CLI 登录终端".to_string())
    }
}

/// 获取 Windows 当前鼠标光标的物理屏幕坐标。
#[cfg(target_os = "windows")]
pub fn get_cursor_physical_pos() -> Option<(i32, i32)> {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(lp_point: *mut Point) -> i32;
    }

    let mut point = Point { x: 0, y: 0 };
    let ok = unsafe { GetCursorPos(&mut point) };
    if ok != 0 {
        Some((point.x, point.y))
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_cursor_physical_pos() -> Option<(i32, i32)> {
    None
}

fn is_allowed_ipc_action(action: &str) -> bool {
    IPC_ACTIONS.iter().any(|allowed| *allowed == action)
}

/// 从启动参数中解析 `metor://toggle|open|refresh`。
pub fn parse_uri_action_from_args() -> Option<String> {
    const PREFIX: &str = "metor://";
    for arg in std::env::args().skip(1) {
        if !arg.to_ascii_lowercase().starts_with(PREFIX) {
            continue;
        }
        let rest = &arg[PREFIX.len()..];
        let action = rest.trim_end_matches('/').to_ascii_lowercase();
        if is_allowed_ipc_action(&action) {
            return Some(action);
        }
    }
    None
}

fn push_unique_dir(dirs: &mut Vec<PathBuf>, dir: PathBuf) {
    if !dirs.iter().any(|existing| existing == &dir) {
        dirs.push(dir);
    }
}

fn ipc_candidate_dirs() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(local) = dirs::data_local_dir() {
        push_unique_dir(&mut candidates, local.join("dev.metor.app"));
    }
    if let Some(data) = dirs::data_dir() {
        push_unique_dir(&mut candidates, data.join("dev.metor.app"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            push_unique_dir(&mut candidates, parent.join("metor-data"));
        }
    }
    push_unique_dir(&mut candidates, std::env::temp_dir().join("metor-data"));
    candidates
}

/// 尝试把动作转发给已运行的实例；成功收到 `OK` 返回 `true`。
pub fn try_forward_to_running_instance(action: &str) -> bool {
    let action = action.trim().to_ascii_lowercase();
    if !is_allowed_ipc_action(&action) {
        return false;
    }

    for data_dir in ipc_candidate_dirs() {
        let handshake_path = data_dir.join(IPC_FILE_NAME);
        let raw = match fs::read_to_string(&handshake_path) {
            Ok(raw) => raw,
            Err(_) => continue,
        };
        let handshake = match serde_json::from_str::<IpcHandshake>(&raw) {
            Ok(handshake) => handshake,
            Err(_) => continue,
        };
        if handshake.pid == 0 {
            continue;
        }

        let address = SocketAddr::from(([127, 0, 0, 1], handshake.port));
        let mut stream =
            match TcpStream::connect_timeout(&address, Duration::from_millis(350)) {
                Ok(stream) => stream,
                Err(_) => continue,
            };
        if stream
            .set_read_timeout(Some(Duration::from_millis(500)))
            .is_err()
        {
            continue;
        }
        if stream
            .set_write_timeout(Some(Duration::from_millis(500)))
            .is_err()
        {
            continue;
        }

        let payload = format!("{} {}\n", handshake.token, action);
        if stream.write_all(payload.as_bytes()).is_err() {
            continue;
        }

        let mut buffer = [0u8; 64];
        if let Ok(read) = stream.read(&mut buffer) {
            if read > 0 {
                let response = String::from_utf8_lossy(&buffer[..read]);
                if response.trim() == "OK" {
                    return true;
                }
            }
        }
    }
    false
}

/// 生成 32 字符 hex token：纳秒时间 + PID + 栈地址 + 随机哈希状态混合。
fn generate_ipc_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let stack_marker = 0u8;
    let stack_address = (&stack_marker as *const u8 as usize) as u128;
    let random_state = RandomState::new();

    let mut token = String::with_capacity(32);
    for round in 0u64..2 {
        let mut hasher = random_state.build_hasher();
        hasher.write_u128(nanos);
        hasher.write_u128(pid);
        hasher.write_u128(stack_address);
        hasher.write_u64(round);
        token.push_str(&format!("{:016x}", hasher.finish()));
    }
    token
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// 启动本地回环 IPC 服务，并把端口 / Token / PID 写入数据目录。
pub fn start_ipc_server<F>(data_dir: &Path, on_action: F) -> Result<(), String>
where
    F: Fn(String) + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("启动本地 IPC 监听失败: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("读取本地 IPC 端口失败: {err}"))?
        .port();
    let token = generate_ipc_token();

    fs::create_dir_all(data_dir).map_err(|err| format!("创建 IPC 数据目录失败: {err}"))?;
    let handshake = IpcHandshake {
        port,
        token: token.clone(),
        pid: std::process::id(),
    };
    let bytes = serde_json::to_vec(&handshake)
        .map_err(|err| format!("序列化 IPC 握手信息失败: {err}"))?;
    let target = data_dir.join(IPC_FILE_NAME);
    let tmp = data_dir.join(IPC_TMP_NAME);
    write_atomic(&target, &tmp, &bytes, "IPC 握手信息")?;

    std::thread::spawn(move || {
        for connection in listener.incoming() {
            let Ok(mut stream) = connection else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));

            let mut buffer = [0u8; 256];
            let mut length = 0usize;
            while length < buffer.len() {
                match stream.read(&mut buffer[length..]) {
                    Ok(0) => break,
                    Ok(read) => {
                        length += read;
                        if buffer[..length].contains(&b'\n') {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            if length == 0 {
                continue;
            }

            let received = String::from_utf8_lossy(&buffer[..length]);
            let line = received.lines().next().unwrap_or("");
            let Some((received_token, raw_action)) = line.split_once(' ') else {
                continue;
            };
            if !constant_time_eq(received_token.as_bytes(), token.as_bytes()) {
                continue;
            }
            let action = raw_action.trim().to_ascii_lowercase();
            if !is_allowed_ipc_action(&action) {
                continue;
            }

            let _ = stream.write_all(b"OK\n");
            let _ = stream.flush();
            on_action(action);
        }
    });

    Ok(())
}

/// 仅当 IPC 文件中记录的 PID 仍是当前进程时才删除，避免误删新实例的文件。
pub fn cleanup_ipc_file(data_dir: &Path) {
    let path = data_dir.join(IPC_FILE_NAME);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(_) => return,
    };
    let handshake = match serde_json::from_str::<IpcHandshake>(&raw) {
        Ok(handshake) => handshake,
        Err(_) => return,
    };
    if handshake.pid == std::process::id() {
        let _ = fs::remove_file(&path);
    }
}
