//! 阿里云百炼（Bailian）个人版 Token Plan 额度查询。
//!
//! 只依赖本机已安装的 `bl` CLI：所有网络请求与鉴权都由 CLI 自己完成，Metor
//! 不读取、不保存任何凭据。子进程在 `tokio::task::spawn_blocking` 中同步执行，
//! 自带 20 秒超时保护，并在后台线程中并发读取 stdout/stderr，避免阻塞 Tauri
//! 主线程，也避免输出超过 OS pipe 缓冲区时子进程死锁。
//!
//! 注意：本文件所属版本的 `tokio` 只启用了 `rt-multi-thread` / `macros`，
//! 没有 `process` / `time` feature，因此这里刻意使用 `std::process` +
//! `std::thread::sleep` 的阻塞实现，禁止改成 `tokio::process` / `tokio::time`。

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows 下创建子进程时不弹出控制台黑框。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const USAGE_TIMEOUT: Duration = Duration::from_secs(20);
const SUBSCRIPTION_TIMEOUT: Duration = Duration::from_secs(8);

const USAGE_ARGS: &[&str] = &["usage", "token-plan", "--output", "json"];

const CONSOLE_USAGE_ARGS: &[&str] = &[
    "console",
    "call",
    "--api",
    "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
    "--data",
    "{}",
];

const CONSOLE_SUBSCRIPTION_ARGS: &[&str] = &[
    "console",
    "call",
    "--api",
    "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
    "--data",
    "{}",
];

const P5H_PERCENT_KEYS: &[&str] = &[
    "per5HourPercentage",
    "per_5h_percentage",
    "fiveHourPercentage",
    "per5HourPercent",
    "per5hPercentage",
];

const P1W_PERCENT_KEYS: &[&str] = &[
    "per1WeekPercentage",
    "per_1w_percentage",
    "oneWeekPercentage",
    "per1WeekPercent",
];

const P1M_PERCENT_KEYS: &[&str] = &[
    "per1MonthPercentage",
    "per_1m_percentage",
    "oneMonthPercentage",
    "per1MonthPercent",
];

fn is_usage_object(map: &Map<String, Value>) -> bool {
    P5H_PERCENT_KEYS
        .iter()
        .chain(P1W_PERCENT_KEYS.iter())
        .chain(P1M_PERCENT_KEYS.iter())
        .any(|key| map.contains_key(*key))
}

const P5H_RESET_KEYS: &[&str] = &[
    "per5HourResetAt",
    "per_5h_reset_at",
    "fiveHourResetAt",
    "per5HourResetTime",
    "per_5h_reset_time",
    "fiveHourResetTime",
    "resetAt5h",
    "resetTime5h",
];

const P1W_RESET_KEYS: &[&str] = &[
    "per1WeekResetAt",
    "per_1w_reset_at",
    "oneWeekResetAt",
    "per1WeekResetTime",
    "per_1w_reset_time",
    "oneWeekResetTime",
    "resetAt1w",
    "resetTime1w",
];

const P1M_RESET_KEYS: &[&str] = &[
    "per1MonthResetAt",
    "per_1m_reset_at",
    "oneMonthResetAt",
    "per1MonthResetTime",
    "per_1m_reset_time",
    "oneMonthResetTime",
    "resetAt1m",
    "resetTime1m",
];

const TIER_KEYS: &[&str] = &["tier", "planTier", "planName", "specType", "packageName"];

/// 仅匹配明确的鉴权/登录失败短语，避免把 "token-plan" 等命令名误判为未登录。
const LOGIN_HINTS: &[&str] = &[
    "not logged",
    "please login",
    "auth login",
    "unauthorized",
    "invalid token",
    "token expired",
    "expired token",
    "no credential",
    "missing credential",
    "http 401",
    "status 401",
    "code\":401",
    "未登录",
    "请先登录",
    "登录已过期",
    "认证失败",
];

const NOT_INSTALLED_NOTE: &str =
    "未在本机检测到阿里云百炼 CLI（bl）。请在终端运行：npm install -g bailian-cli 并执行 bl auth login --oauth（Windows 若报错可改用 bl auth login --console）登录后重试";
const NOT_LOGGED_IN_NOTE: &str =
    "已检测到 bl CLI，但尚未登录或登录态已过期。请在终端执行 bl auth login --oauth（Windows 若报错可改用 bl auth login --console）完成登录后刷新";
const SUCCESS_NOTE: &str = "已通过本机 bl CLI 获取阿里云百炼个人版 Token Plan 额度。";

/// 百炼个人版 Token Plan 报告。字段与前端 `BailianTokenPlanReport` 一一对应。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BailianTokenPlanReport {
    pub cli_installed: bool,
    pub cli_path: Option<String>,
    pub authenticated: bool,
    pub plan_tier: Option<String>,
    pub per_5h_percent: Option<f64>,
    pub per_5h_reset_at: Option<String>,
    pub per_1w_percent: Option<f64>,
    pub per_1w_reset_at: Option<String>,
    pub per_1m_percent: Option<f64>,
    pub per_1m_reset_at: Option<String>,
    pub source_command: Option<String>,
    pub note: String,
}

/// 定位本机的 `bl` CLI。
///
/// - `custom_path` 非空时只认用户显式给出的路径 / 目录，找不到直接返回 `None`
///   （不会静默回退到 PATH，避免用户填错路径却查到别的 CLI）。
/// - `custom_path` 为空时依次尝试 PATH、Windows 常见安装目录。
///
/// 该函数同时供 `commands::probe` 自动探测复用。
pub fn detect_bailian_cli_path(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom_path {
        let cleaned = raw.trim().trim_matches('"').trim();
        if !cleaned.is_empty() {
            return locate_explicit_cli(cleaned);
        }
    }

    locate_cli_from_path().or_else(locate_cli_in_common_dirs)
}

fn expand_tilde(raw: &str) -> PathBuf {
    if raw == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    if let Some(rest) = raw
        .strip_prefix("~/")
        .or_else(|| raw.strip_prefix("~\\"))
    {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn is_allowed_cli_filename(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| {
            matches!(
                n.to_ascii_lowercase().as_str(),
                "bl" | "bl.exe" | "bl.cmd" | "bl.bat" | "bailian" | "bailian.exe" | "bailian.cmd"
            )
        })
        .unwrap_or(false)
}

/// 用户显式指定路径：文件需为 bl / bailian 可执行文件；目录则在其中找 `bl.exe` / `bl.cmd` / `bl`。
/// 找不到返回 `None`，绝不回退到系统 PATH，也不执行非白名单程序。
fn locate_explicit_cli(raw: &str) -> Option<PathBuf> {
    let candidate = expand_tilde(raw);
    if candidate.is_file() {
        return is_allowed_cli_filename(&candidate).then_some(candidate);
    }
    if candidate.is_dir() {
        for name in ["bl.exe", "bl.cmd", "bl.bat", "bl"] {
            let child = candidate.join(name);
            if child.is_file() {
                return Some(child);
            }
        }
    }
    None
}

#[cfg(windows)]
const CLI_FILE_NAMES: &[&str] = &["bl.exe", "bl.cmd", "bl.bat"];
#[cfg(not(windows))]
const CLI_FILE_NAMES: &[&str] = &["bl"];

fn locate_cli_from_path() -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let dir_display = dir.to_string_lossy();
        let trimmed = dir_display.trim().trim_matches('"');
        if trimmed.is_empty() {
            continue;
        }
        let base = PathBuf::from(trimmed);
        for name in CLI_FILE_NAMES {
            let candidate = base.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(windows)]
fn locate_cli_in_common_dirs() -> Option<PathBuf> {
    // %USERPROFILE%\.bailian\bin\bl.exe
    if let Some(home) = dirs::home_dir() {
        let candidate = home.join(".bailian").join("bin").join("bl.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // %LOCALAPPDATA%\bailian\bl.exe
    if let Some(local) = dirs::data_local_dir() {
        let candidate = local.join("bailian").join("bl.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // %APPDATA%\npm\bl.cmd（dirs::config_dir() 即 Roaming）
    if let Some(roaming) = dirs::config_dir() {
        let candidate = roaming.join("npm").join("bl.cmd");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // %USERPROFILE%\AppData\Roaming\npm\bl.cmd
    if let Some(home) = dirs::home_dir() {
        let candidate = home
            .join("AppData")
            .join("Roaming")
            .join("npm")
            .join("bl.cmd");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

#[cfg(not(windows))]
fn locate_cli_in_common_dirs() -> Option<PathBuf> {
    None
}

struct CliOutput {
    stdout: String,
    stderr: String,
    success: bool,
    timed_out: bool,
}

#[derive(Debug, Default, Clone)]
struct UsageSnapshot {
    per_5h_percent: Option<f64>,
    per_5h_reset_at: Option<String>,
    per_1w_percent: Option<f64>,
    per_1w_reset_at: Option<String>,
    per_1m_percent: Option<f64>,
    per_1m_reset_at: Option<String>,
}

impl UsageSnapshot {
    fn has_any_percent(&self) -> bool {
        self.per_5h_percent.is_some()
            || self.per_1w_percent.is_some()
            || self.per_1m_percent.is_some()
    }
}

/// 限制单次子进程 stdout/stderr 最多读取 1MB，防止异常 CLI 刷屏消耗过多内存。
const MAX_PIPE_READ_BYTES: u64 = 1024 * 1024;

#[cfg(windows)]
fn has_unsafe_cmd_chars(path: &str) -> bool {
    path.chars()
        .any(|ch| matches!(ch, '&' | '|' | '<' | '>' | '^' | '%' | '"' | '\r' | '\n'))
}

fn build_command(cli_path: &Path, args: &[&str]) -> Result<Command, String> {
    let is_script = cli_path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
        .map(|ext| ext == "cmd" || ext == "bat")
        .unwrap_or(false);

    // .cmd / .bat 必须经由 cmd.exe 执行；其余直接启动可执行文件。
    // 参数全部来自 Rust 侧硬编码常量，绝不拼接不可信 shell 字符串。
    let mut command = if is_script {
        #[cfg(windows)]
        {
            let path_str = cli_path.to_string_lossy();
            if has_unsafe_cmd_chars(&path_str) {
                return Err("bl CLI 路径包含不安全的批处理特殊字符，已拒绝执行".to_string());
            }
            let mut cmd = Command::new("cmd.exe");
            // /D 禁用 AutoRun，/S 精确剥离最外层一对引号，兼容含空格与 (x86) 的路径
            let joined_args = args.join(" ");
            cmd.args(["/D", "/S", "/C"]);
            cmd.raw_arg(format!("\"\"{path_str}\" {joined_args}\""));
            cmd
        }
        #[cfg(not(windows))]
        {
            let mut cmd = Command::new(cli_path);
            cmd.args(args.iter().copied());
            cmd
        }
    } else {
        let mut cmd = Command::new(cli_path);
        cmd.args(args.iter().copied());
        cmd
    };

    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    Ok(command)
}

fn spawn_pipe_reader<R>(reader: R) -> Receiver<Vec<u8>>
where
    R: Read + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = reader.take(MAX_PIPE_READ_BYTES).read_to_end(&mut buffer);
        let _ = tx.send(buffer);
    });
    rx
}

fn kill_process_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        // Windows 下 .cmd 经由 cmd.exe 启动 node.exe，需用 taskkill /T 结束整棵进程树，避免孤儿进程与管道泄漏
        let pid = child.id().to_string();
        let mut killer = Command::new("taskkill");
        killer
            .args(["/PID", &pid, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = killer.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn collect_pipe(receiver: Option<Receiver<Vec<u8>>>, wait: Duration) -> String {
    match receiver {
        Some(rx) => match rx.recv_timeout(wait) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(_) => String::new(),
        },
        None => String::new(),
    }
}

/// 同步执行 `bl` 命令：
/// - stdin 置空，防止 CLI 等待键盘输入；
/// - stdout / stderr 由后台线程并发读取，避免 4KB pipe 缓冲区写满导致死锁；
/// - 用 `try_wait` 轮询 + `Instant` 实现超时，超时后 kill + wait。
fn run_cli(cli_path: &Path, args: &[&str], timeout: Duration) -> Result<CliOutput, String> {
    let mut command = build_command(cli_path, args)?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("无法启动 bl CLI（{}）：{err}", cli_path.display()))?;

    let stdout_rx = child.stdout.take().map(spawn_pipe_reader);
    let stderr_rx = child.stderr.take().map(spawn_pipe_reader);

    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(err) => {
                kill_process_tree(&mut child);
                return Err(format!("等待 bl CLI 结束时出错：{err}"));
            }
        }

        if started.elapsed() >= timeout {
            timed_out = true;
            kill_process_tree(&mut child);
            break None;
        }

        std::thread::sleep(Duration::from_millis(80));
    };

    let read_wait = if timed_out {
        Duration::from_millis(300)
    } else {
        Duration::from_secs(2)
    };
    let stdout = collect_pipe(stdout_rx, read_wait);
    let stderr = collect_pipe(stderr_rx, read_wait);

    let success = status.map(|status| status.success()).unwrap_or(false);

    Ok(CliOutput {
        stdout,
        stderr,
        success,
        timed_out,
    })
}

/// 从可能混有 Node.js warning 日志的输出中提取 JSON：
/// 先整段解析，失败则取第一个 `{` 到最后一个 `}` 再解析。
fn extract_json_value(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return Some(value);
    }

    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&trimmed[start..=end]).ok()
}

/// 深度优先查找包含用量字段的 JSON Object（最多 8 层）。
fn find_usage_object(value: &Value) -> Option<&Map<String, Value>> {
    fn walk<'a>(value: &'a Value, depth: usize) -> Option<&'a Map<String, Value>> {
        if depth > 8 {
            return None;
        }
        match value {
            Value::Object(map) => {
                if is_usage_object(map) {
                    return Some(map);
                }
                for child in map.values() {
                    if let Some(found) = walk(child, depth + 1) {
                        return Some(found);
                    }
                }
                None
            }
            Value::Array(items) => {
                for child in items {
                    if let Some(found) = walk(child, depth + 1) {
                        return Some(found);
                    }
                }
                None
            }
            _ => None,
        }
    }

    walk(value, 0)
}

fn lookup_value<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|key| map.get(*key))
}

fn parse_raw_percent(value: &Value) -> Option<(f64, bool)> {
    match value {
        Value::Number(number) => {
            let v = number.as_f64()?;
            if v.is_finite() && v >= 0.0 {
                Some((v, false))
            } else {
                None
            }
        }
        Value::String(text) => {
            let trimmed = text.trim();
            let has_pct_sign = trimmed.ends_with('%');
            let v = trimmed
                .trim_end_matches('%')
                .trim()
                .parse::<f64>()
                .ok()?;
            if v.is_finite() && v >= 0.0 {
                Some((v, has_pct_sign))
            } else {
                None
            }
        }
        _ => None,
    }
}

fn finish_percent(raw: Option<(f64, bool)>, whole_object_is_percent: bool) -> Option<f64> {
    let (v, has_pct_sign) = raw?;
    let percent = if has_pct_sign || whole_object_is_percent {
        v
    } else {
        // 百炼个人版官方 usage 接口实测返回 0.0..=1.0 比例小数
        v * 100.0
    };
    let clamped = percent.clamp(0.0, 100.0);
    Some((clamped * 100.0).round() / 100.0)
}

fn lookup_reset(map: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    lookup_value(map, keys).and_then(normalize_reset_time)
}

fn extract_usage_snapshot(map: &Map<String, Value>) -> UsageSnapshot {
    let raw_5h = lookup_value(map, P5H_PERCENT_KEYS).and_then(parse_raw_percent);
    let raw_1w = lookup_value(map, P1W_PERCENT_KEYS).and_then(parse_raw_percent);
    let raw_1m = lookup_value(map, P1M_PERCENT_KEYS).and_then(parse_raw_percent);

    // 按整个 usage 对象统一判断量纲：若任一字段显式带 % 或 > 1.0，则整组按 0..100 百分数处理
    let whole_is_percent = [raw_5h, raw_1w, raw_1m]
        .into_iter()
        .flatten()
        .any(|(v, has_sign)| has_sign || v > 1.0);

    UsageSnapshot {
        per_5h_percent: finish_percent(raw_5h, whole_is_percent),
        per_5h_reset_at: lookup_reset(map, P5H_RESET_KEYS),
        per_1w_percent: finish_percent(raw_1w, whole_is_percent),
        per_1w_reset_at: lookup_reset(map, P1W_RESET_KEYS),
        per_1m_percent: finish_percent(raw_1m, whole_is_percent),
        per_1m_reset_at: lookup_reset(map, P1M_RESET_KEYS),
    }
}

/// 重置时间归一化：秒 / 毫秒时间戳（含浮点）转为 RFC3339；RFC3339 字符串则统一为 UTC。
fn normalize_reset_time(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) => {
            if let Some(timestamp) = number.as_i64() {
                return format_timestamp(timestamp);
            }
            if let Some(unsigned) = number.as_u64() {
                return format_timestamp(i64::try_from(unsigned).ok()?);
            }
            let float_value = number.as_f64()?;
            if float_value.is_finite() && float_value > 0.0 && float_value < i64::MAX as f64 {
                return format_timestamp(float_value as i64);
            }
            None
        }
        Value::String(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            if trimmed.chars().all(|ch| ch.is_ascii_digit()) {
                let timestamp = trimmed.parse::<i64>().ok()?;
                return format_timestamp(timestamp);
            }
            if let Ok(float_value) = trimmed.parse::<f64>() {
                if float_value.is_finite() && float_value > 0.0 {
                    return format_timestamp(float_value as i64);
                }
            }
            let parsed = DateTime::parse_from_rfc3339(trimmed).ok()?;
            Some(parsed.with_timezone(&Utc).to_rfc3339())
        }
        _ => None,
    }
}

fn format_timestamp(timestamp: i64) -> Option<String> {
    if timestamp <= 0 {
        return None;
    }
    // 合理时间戳范围（2020-01-01 ~ 2100-01-01），避免把剩余秒数或微秒/纳秒误转成 1970 / 数万年后
    const MIN_SEC: i64 = 1_577_836_800;
    const MAX_SEC: i64 = 4_102_444_800;
    let datetime = if timestamp >= 1_000_000_000_000 {
        let secs = timestamp / 1000;
        if !(MIN_SEC..=MAX_SEC).contains(&secs) {
            return None;
        }
        DateTime::<Utc>::from_timestamp_millis(timestamp)?
    } else {
        if !(MIN_SEC..=MAX_SEC).contains(&timestamp) {
            return None;
        }
        DateTime::<Utc>::from_timestamp(timestamp, 0)?
    };
    Some(datetime.to_rfc3339())
}

/// 递归查找套餐档位字段（限制 8 层）。
fn find_tier_in_json(value: &Value) -> Option<String> {
    find_first_non_empty_string(value, TIER_KEYS, 0)
}

fn find_first_non_empty_string(value: &Value, keys: &[&str], depth: usize) -> Option<String> {
    if depth > 8 {
        return None;
    }
    match value {
        Value::Object(map) => {
            for key in keys {
                if let Some(Value::String(text)) = map.get(*key) {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
            for child in map.values() {
                if let Some(found) = find_first_non_empty_string(child, keys, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(items) => {
            for child in items {
                if let Some(found) = find_first_non_empty_string(child, keys, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn command_display(args: &[&str]) -> String {
    format!("bl {}", args.join(" "))
}

fn record_attempt(diagnostics: &mut String, excerpt: &mut String, output: &CliOutput) {
    diagnostics.push_str(&output.stdout);
    diagnostics.push('\n');
    diagnostics.push_str(&output.stderr);
    diagnostics.push('\n');

    if output.timed_out {
        diagnostics.push_str("bl CLI 命令执行超时（已强制终止进程）\n");
    }

    let candidate = if !output.stderr.trim().is_empty() {
        output.stderr.trim()
    } else {
        output.stdout.trim()
    };

    if output.timed_out {
        if !excerpt.is_empty() {
            excerpt.push('\n');
        }
        excerpt.push_str("bl CLI 命令执行超时（已强制终止进程）");
    }

    if !candidate.is_empty() {
        if !excerpt.is_empty() {
            excerpt.push('\n');
        }
        excerpt.push_str(candidate);
    }
}

/// 生成用于 note 的短错误文本：清理换行、截断 180 字符，并对疑似
/// token / secret 的长串做脱敏，避免凭据泄漏到日志或 UI。
fn short_error_for_note(raw: &str) -> String {
    let mut cleaned = String::new();
    for ch in raw.chars().take(4096) {
        match ch {
            '\r' | '\n' | '\t' => cleaned.push(' '),
            _ => cleaned.push(ch),
        }
    }

    let mut parts: Vec<String> = Vec::new();
    let mut redact_next = false;
    for word in cleaned.split_whitespace() {
        let lowered = word.to_ascii_lowercase();
        let word_len = word.chars().count();
        let is_ascii = word.is_ascii();
        let looks_secret = redact_next
            || lowered == "bearer"
            || (is_ascii && word_len > 64)
            || (lowered.starts_with("ltai") && word_len >= 16)
            || (lowered.contains("sk-") && word_len > 16)
            || ((lowered.contains("api_key=")
                || lowered.contains("apikey=")
                || lowered.contains("token=")
                || lowered.contains("token:"))
                && word_len > 24);

        if looks_secret {
            parts.push("[redacted]".to_string());
        } else {
            parts.push(word.to_string());
        }
        redact_next = lowered == "bearer";
    }

    let joined = parts.join(" ");
    if joined.is_empty() {
        return "CLI 未返回可解析的 JSON 输出".to_string();
    }

    let truncated: String = joined.chars().take(180).collect();
    if joined.chars().count() > 180 {
        format!("{truncated}…")
    } else {
        truncated
    }
}

/// 轻量尝试从 subscription 接口补充套餐档位；任何失败都静默忽略。
fn fetch_plan_tier_from_subscription(cli_path: &Path) -> Option<String> {
    let output = run_cli(cli_path, CONSOLE_SUBSCRIPTION_ARGS, SUBSCRIPTION_TIMEOUT).ok()?;
    if output.timed_out {
        return None;
    }
    let json = extract_json_value(&output.stdout)?;
    find_tier_in_json(&json)
}

fn not_installed_report() -> BailianTokenPlanReport {
    BailianTokenPlanReport {
        cli_installed: false,
        cli_path: None,
        authenticated: false,
        plan_tier: None,
        per_5h_percent: None,
        per_5h_reset_at: None,
        per_1w_percent: None,
        per_1w_reset_at: None,
        per_1m_percent: None,
        per_1m_reset_at: None,
        source_command: None,
        note: NOT_INSTALLED_NOTE.to_string(),
    }
}

fn fetch_bailian_token_plan_blocking(custom_cli_path: Option<&str>) -> BailianTokenPlanReport {
    let Some(cli_path) = detect_bailian_cli_path(custom_cli_path) else {
        return not_installed_report();
    };

    let cli_path_string = cli_path.to_string_lossy().into_owned();
    let mut diagnostics = String::new();
    let mut error_excerpt = String::new();
    let mut last_source_command = Some(command_display(USAGE_ARGS));

    // (完整 JSON, 归一化用量, 来源命令)
    let mut result: Option<(Value, UsageSnapshot, String)> = None;
    let mut primary_json: Option<Value> = None;
    let mut any_timed_out = false;

    // 命令 1（优先）：bl usage token-plan --output json
    match run_cli(&cli_path, USAGE_ARGS, USAGE_TIMEOUT) {
        Ok(output) => {
            record_attempt(&mut diagnostics, &mut error_excerpt, &output);
            if output.timed_out {
                any_timed_out = true;
            } else if output.success {
                if let Some(json) = extract_json_value(&output.stdout) {
                    if let Some(map) = find_usage_object(&json) {
                        let snapshot = extract_usage_snapshot(map);
                        if snapshot.has_any_percent() {
                            result = Some((
                                json.clone(),
                                snapshot,
                                command_display(USAGE_ARGS),
                            ));
                        }
                    }
                    primary_json = Some(json);
                }
            }
        }
        Err(err) => {
            diagnostics.push_str(&err);
            diagnostics.push('\n');
            if !error_excerpt.is_empty() {
                error_excerpt.push('\n');
            }
            error_excerpt.push_str(&err);
        }
    }

    // 命令 1 失败 / 没有可用百分比且未超时时，回退到控制台个人用量接口。
    if result.is_none() && !any_timed_out {
        last_source_command = Some(command_display(CONSOLE_USAGE_ARGS));
        match run_cli(&cli_path, CONSOLE_USAGE_ARGS, USAGE_TIMEOUT) {
            Ok(output) => {
                record_attempt(&mut diagnostics, &mut error_excerpt, &output);
                if output.timed_out {
                    any_timed_out = true;
                } else if output.success {
                    if let Some(json) = extract_json_value(&output.stdout) {
                        if let Some(map) = find_usage_object(&json) {
                            let snapshot = extract_usage_snapshot(map);
                            if snapshot.has_any_percent() {
                                result = Some((
                                    json.clone(),
                                    snapshot,
                                    command_display(CONSOLE_USAGE_ARGS),
                                ));
                            }
                        }
                    }
                }
            }
            Err(err) => {
                diagnostics.push_str(&err);
                diagnostics.push('\n');
                if !error_excerpt.is_empty() {
                    error_excerpt.push('\n');
                }
                error_excerpt.push_str(&err);
            }
        }
    }

    let Some((usage_json, snapshot, source_command)) = result else {
        let lowered = diagnostics.to_ascii_lowercase();
        let looks_like_auth_issue =
            !any_timed_out && LOGIN_HINTS.iter().any(|hint| lowered.contains(hint));

        let note = if any_timed_out {
            "调用 bl CLI 超时（超过 20 秒未响应，请检查网络连接或代理配置）".to_string()
        } else if looks_like_auth_issue {
            NOT_LOGGED_IN_NOTE.to_string()
        } else {
            let short_err = short_error_for_note(&error_excerpt);
            format!(
                "调用 bl CLI 未获取到个人版 Token Plan 额度（请确认已登录且为个人版订阅）：{short_err}"
            )
        };

        return BailianTokenPlanReport {
            cli_installed: true,
            cli_path: Some(cli_path_string),
            authenticated: false,
            plan_tier: None,
            per_5h_percent: None,
            per_5h_reset_at: None,
            per_1w_percent: None,
            per_1w_reset_at: None,
            per_1m_percent: None,
            per_1m_reset_at: None,
            source_command: last_source_command,
            note,
        };
    };

    // 套餐档位：先查当前用量 JSON，再查命令 1 的 JSON，最后才轻量请求订阅接口。
    let mut plan_tier = find_tier_in_json(&usage_json);
    if plan_tier.is_none() {
        plan_tier = primary_json.as_ref().and_then(find_tier_in_json);
    }
    if plan_tier.is_none() {
        plan_tier = fetch_plan_tier_from_subscription(&cli_path);
    }

    BailianTokenPlanReport {
        cli_installed: true,
        cli_path: Some(cli_path_string),
        authenticated: true,
        plan_tier,
        per_5h_percent: snapshot.per_5h_percent,
        per_5h_reset_at: snapshot.per_5h_reset_at,
        per_1w_percent: snapshot.per_1w_percent,
        per_1w_reset_at: snapshot.per_1w_reset_at,
        per_1m_percent: snapshot.per_1m_percent,
        per_1m_reset_at: snapshot.per_1m_reset_at,
        source_command: Some(source_command),
        note: SUCCESS_NOTE.to_string(),
    }
}

/// 查询阿里云百炼个人版 Token Plan 额度。
///
/// 通过 `spawn_blocking` 把同步子进程操作移出异步运行时，绝不阻塞 Tauri 主线程。
#[tauri::command]
pub async fn fetch_bailian_token_plan(
    custom_cli_path: Option<String>,
) -> Result<BailianTokenPlanReport, String> {
    tokio::task::spawn_blocking(move || {
        fetch_bailian_token_plan_blocking(custom_cli_path.as_deref())
    })
    .await
    .map_err(|err| format!("百炼 Token Plan 查询任务异常：{err}"))
}
