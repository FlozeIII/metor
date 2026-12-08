use crate::commands::secrets::secret_set;
use chrono::{DateTime, Datelike, Duration, Local, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const ALLOWED_ENV_VARS: &[(&str, &str, &str)] = &[
    ("DEEPSEEK_API_KEY", "deepseek", "DeepSeek API"),
    ("DSH_API_KEY", "deepseek", "DeepSeek Harness API"),
    ("SILICONFLOW_API_KEY", "siliconflow", "硅基流动 SiliconFlow"),
    ("MOONSHOT_API_KEY", "moonshot", "Moonshot / Kimi API"),
    ("KIMI_API_KEY", "moonshot", "Moonshot / Kimi API"),
    ("OPENROUTER_API_KEY", "openrouter", "OpenRouter API"),
    ("OPENAI_API_KEY", "openai", "OpenAI / 兼容 API"),
    ("ANTHROPIC_API_KEY", "new_api", "Anthropic / 兼容接口"),
    ("ANTHROPIC_AUTH_TOKEN", "new_api", "Anthropic Auth Token"),
    ("GEMINI_API_KEY", "gemini_api", "Gemini API"),
    ("GOOGLE_API_KEY", "gemini_api", "Google AI Studio"),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEnvVar {
    pub env_name: String,
    pub suggested_provider: String,
    pub label: String,
    pub masked_preview: String,
    pub base_url: Option<String>,
    pub source_note: String,
    /// 可供 Rust 直接安全导入凭据库的来源标识（避免前端接触明文）
    pub import_source_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedToolDir {
    pub tool_id: String,
    pub suggested_provider: String,
    pub label: String,
    pub path: String,
    pub detail: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProbeResult {
    pub env_vars: Vec<DetectedEnvVar>,
    pub local_tools: Vec<DetectedToolDir>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyTokenUsage {
    pub date: String,
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub estimated_cost_usd: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeUsageReport {
    pub found: bool,
    pub base_dir: String,
    pub scanned_files: usize,
    /// 检测到的底层后端类型：anthropic | deepseek | custom_api
    pub backend_provider: String,
    pub backend_model: Option<String>,
    pub window_5h_requests: u64,
    pub window_5h_tokens: u64,
    pub window_5h_cost_usd: f64,
    pub window_5h_reset_at: Option<String>,
    pub today_requests: u64,
    pub today_tokens: u64,
    pub today_cost_usd: f64,
    pub week_requests: u64,
    pub week_tokens: u64,
    pub week_cost_usd: f64,
    pub daily: Vec<DailyTokenUsage>,
    pub note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiCliUsageReport {
    pub found: bool,
    pub base_dir: String,
    pub auth_type: String,
    pub default_model: Option<String>,
    pub oauth_logged_in: bool,
    pub oauth_expiry_at: Option<String>,
    pub today_requests: u64,
    pub today_tokens: u64,
    pub week_requests: u64,
    pub week_tokens: u64,
    pub daily_limit_hint: u64,
    pub scanned_sessions: usize,
    pub note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityUsageReport {
    pub found: bool,
    pub base_dir: String,
    pub scanned_sessions: usize,
    pub window_5h_requests: u64,
    pub window_5h_tokens: u64,
    pub window_5h_reset_at: Option<String>,
    pub today_requests: u64,
    pub today_tokens: u64,
    pub week_requests: u64,
    pub week_tokens: u64,
    pub daily: Vec<DailyTokenUsage>,
    pub note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexCliUsageReport {
    pub found: bool,
    pub base_dir: String,
    pub scanned_sessions: usize,
    pub window_5h_requests: u64,
    pub window_5h_tokens: u64,
    pub window_5h_reset_at: Option<String>,
    pub today_requests: u64,
    pub today_tokens: u64,
    pub week_requests: u64,
    pub week_tokens: u64,
    pub daily: Vec<DailyTokenUsage>,
    pub note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QwenCliUsageReport {
    pub found: bool,
    pub base_dir: String,
    pub scanned_files: usize,
    pub default_model: Option<String>,
    pub usage_statistics_enabled: Option<bool>,
    pub window_5h_requests: u64,
    pub window_5h_tokens: u64,
    pub window_5h_reset_at: Option<String>,
    pub today_requests: u64,
    pub today_tokens: u64,
    pub week_requests: u64,
    pub week_tokens: u64,
    pub month_requests: u64,
    pub month_tokens: u64,
    pub daily: Vec<DailyTokenUsage>,
    pub note: String,
}

struct DiscoveredSecret {
    import_source_id: String,
    env_name: String,
    suggested_provider: String,
    label: String,
    secret_value: String,
    base_url: Option<String>,
    source_note: String,
}

fn mask_secret(val: &str) -> String {
    let trimmed = val.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}****{tail}")
}

fn collect_files_with_ext_inner(
    dir: &Path,
    ext: &str,
    cutoff: SystemTime,
    depth: usize,
    max_depth: usize,
    out: &mut Vec<PathBuf>,
) {
    if depth > max_depth || out.len() >= 400 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if matches!(
                name_str.as_ref(),
                "node_modules" | ".git" | "target" | "scratch" | "browser_sandbox"
            ) {
                continue;
            }
            collect_files_with_ext_inner(&path, ext, cutoff, depth + 1, max_depth, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case(ext))
            .unwrap_or(false)
        {
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    if modified >= cutoff {
                        out.push(path);
                    }
                }
            }
        }
    }
}

fn collect_files_with_ext(dir: &Path, ext: &str, max_age_days: i64, out: &mut Vec<PathBuf>) {
    let cutoff = SystemTime::now()
        .checked_sub(std::time::Duration::from_secs(
            (max_age_days.max(1) as u64) * 86_400,
        ))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    collect_files_with_ext_inner(dir, ext, cutoff, 0, 4, out);
}

/// 仅扫描 brain 第一层会话目录的公开 transcript.jsonl，避免递归遍历大量临时/媒体文件
fn collect_antigravity_transcripts(brain_dir: &Path, max_age_days: i64) -> Vec<PathBuf> {
    let cutoff = SystemTime::now()
        .checked_sub(std::time::Duration::from_secs(
            (max_age_days.max(1) as u64) * 86_400,
        ))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut results = Vec::new();
    let Ok(entries) = fs::read_dir(brain_dir) else {
        return results;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let transcript = path
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if let Ok(meta) = fs::metadata(&transcript) {
            if let Ok(modified) = meta.modified() {
                if modified >= cutoff {
                    results.push(transcript);
                }
            }
        }
    }
    results
}

/// 只读列出 Qwen CLI `~/.qwen/usage` 下符合 `token-usage-*.jsonl` 命名的日志文件
fn collect_qwen_token_usage_files(dir: &Path) -> Vec<PathBuf> {
    let mut results = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return results;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let name_lower = name.to_ascii_lowercase();
        if name_lower.starts_with("token-usage-") && name_lower.ends_with(".jsonl") {
            results.push(path);
        }
    }
    results
}

fn infer_provider_from_url_and_key(key_name: &str, base_url: Option<&str>) -> (&'static str, &'static str) {
    let url = base_url.unwrap_or("").to_lowercase();
    let key = key_name.to_uppercase();
    if url.contains("deepseek") || key.contains("DEEPSEEK") || key.contains("DSH") {
        return ("deepseek", "DeepSeek / Harness");
    }
    if url.contains("siliconflow") || key.contains("SILICONFLOW") {
        return ("siliconflow", "硅基流动 SiliconFlow");
    }
    if url.contains("moonshot") || url.contains("kimi") || key.contains("MOONSHOT") || key.contains("KIMI") {
        return ("moonshot", "Moonshot / Kimi");
    }
    if url.contains("openrouter") || key.contains("OPENROUTER") {
        return ("openrouter", "OpenRouter");
    }
    if url.contains("generativelanguage") || key.contains("GEMINI") || key.contains("GOOGLE_API") {
        return ("gemini_api", "Gemini API");
    }
    if url.contains("api.openai.com") || (url.is_empty() && key == "OPENAI_API_KEY") {
        return ("openai", "OpenAI API");
    }
    ("new_api", "API 中转站")
}

/// 从 JSON 配置文件的顶层或 `env` 对象中提取已知 AI 密钥（严格只读白名单路径）
fn extract_secrets_from_json_file(
    path: &Path,
    source_tag: &str,
    display_origin: &str,
    out: &mut Vec<DiscoveredSecret>,
) {
    let Ok(raw) = fs::read_to_string(path) else {
        return;
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return;
    };

    // 1. 检查 env 子对象（如 ~/.claude/settings.json 或 ~/.dsh/settings.json）
    if let Some(env_obj) = v.get("env").and_then(Value::as_object) {
        let base_url = env_obj
            .get("ANTHROPIC_BASE_URL")
            .or_else(|| env_obj.get("DEEPSEEK_BASE_URL"))
            .or_else(|| env_obj.get("OPENAI_BASE_URL"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        for (k, val) in env_obj {
            let Some(secret_str) = val.as_str().map(str::trim).filter(|s| s.len() >= 10) else {
                continue;
            };
            let upper = k.to_uppercase();
            if upper.ends_with("_API_KEY") || upper.ends_with("_AUTH_TOKEN") {
                let (provider, pname) = infer_provider_from_url_and_key(&upper, base_url.as_deref());
                out.push(DiscoveredSecret {
                    import_source_id: format!("json:{source_tag}:env:{k}"),
                    env_name: k.clone(),
                    suggested_provider: provider.to_string(),
                    label: format!("{pname}（来自 {display_origin}）"),
                    secret_value: secret_str.to_string(),
                    base_url: base_url.clone(),
                    source_note: format!("只读读取自 {}", path.display()),
                });
            }
        }
    }

    // 2. 检查顶层常见字段（如 ~/.dsh/config.json 里的 apiKey / api_key / deepseekApiKey）
    let top_base_url = v
        .get("baseUrl")
        .or_else(|| v.get("base_url"))
        .or_else(|| v.get("apiBase"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    for field in ["deepseekApiKey", "deepseek_api_key", "apiKey", "api_key", "token"] {
        if let Some(secret_str) = v
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.len() >= 10)
        {
            let hint_key = if source_tag.contains("dsh") || source_tag.contains("deepseek") {
                "DEEPSEEK_API_KEY"
            } else {
                field
            };
            let (provider, pname) =
                infer_provider_from_url_and_key(hint_key, top_base_url.as_deref());
            out.push(DiscoveredSecret {
                import_source_id: format!("json:{source_tag}:top:{field}"),
                env_name: field.to_string(),
                suggested_provider: provider.to_string(),
                label: format!("{pname}（来自 {display_origin}）"),
                secret_value: secret_str.to_string(),
                base_url: top_base_url.clone(),
                source_note: format!("只读读取自 {}", path.display()),
            });
        }
    }
}

/// 从 .env 样式文件提取已知 AI 密钥
fn extract_secrets_from_dotenv_file(
    path: &Path,
    source_tag: &str,
    display_origin: &str,
    out: &mut Vec<DiscoveredSecret>,
) {
    let Ok(raw) = fs::read_to_string(path) else {
        return;
    };
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut base_url: Option<String> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cleaned = trimmed.strip_prefix("export ").unwrap_or(trimmed);
        let Some((k, v)) = cleaned.split_once('=') else {
            continue;
        };
        let key = k.trim().to_string();
        let val = v
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_string();
        if key.to_uppercase().ends_with("_BASE_URL") && !val.is_empty() {
            base_url = Some(val.clone());
        }
        pairs.push((key, val));
    }

    for (k, val) in pairs {
        if val.len() < 10 {
            continue;
        }
        let upper = k.to_uppercase();
        if upper.ends_with("_API_KEY") || upper.ends_with("_AUTH_TOKEN") {
            let (provider, pname) = infer_provider_from_url_and_key(&upper, base_url.as_deref());
            out.push(DiscoveredSecret {
                import_source_id: format!("dotenv:{source_tag}:{k}"),
                env_name: k,
                suggested_provider: provider.to_string(),
                label: format!("{pname}（来自 {display_origin}）"),
                secret_value: val,
                base_url: base_url.clone(),
                source_note: format!("只读读取自 {}", path.display()),
            });
        }
    }
}

fn discover_all_local_secrets() -> Vec<DiscoveredSecret> {
    let mut discovered: Vec<DiscoveredSecret> = Vec::new();

    // 1. 当前系统/用户环境变量
    let env_anthropic_base = std::env::var("ANTHROPIC_BASE_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let env_openai_base = std::env::var("OPENAI_BASE_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    for (env_name, default_provider, label) in ALLOWED_ENV_VARS {
        if let Ok(val) = std::env::var(env_name) {
            let trimmed = val.trim();
            if trimmed.len() >= 8 {
                let base_url = if env_name.starts_with("ANTHROPIC") {
                    env_anthropic_base.clone()
                } else if env_name.starts_with("OPENAI") {
                    env_openai_base.clone()
                } else {
                    None
                };
                let (provider, _) = if base_url.is_some() {
                    infer_provider_from_url_and_key(env_name, base_url.as_deref())
                } else {
                    (*default_provider, *label)
                };
                discovered.push(DiscoveredSecret {
                    import_source_id: format!("env:{env_name}"),
                    env_name: (*env_name).to_string(),
                    suggested_provider: provider.to_string(),
                    label: (*label).to_string(),
                    secret_value: trimmed.to_string(),
                    base_url,
                    source_note: format!("系统环境变量 {env_name}"),
                });
            }
        }
    }

    // 2. 常见本机工具配置文件（严格只读白名单）
    if let Some(home) = dirs::home_dir() {
        let json_candidates: Vec<(PathBuf, &str, &str)> = vec![
            (home.join(".claude").join("settings.json"), "claude_settings", "Claude Code 配置"),
            (home.join(".dsh").join("settings.json"), "dsh_settings", "DeepSeek Harness"),
            (home.join(".dsh").join("config.json"), "dsh_config", "DeepSeek Harness"),
            (home.join(".deepseek").join("config.json"), "deepseek_config", "DeepSeek 本地配置"),
            (home.join(".config").join("dsh").join("settings.json"), "xdg_dsh_settings", "DeepSeek Harness"),
            (home.join(".config").join("dsh").join("config.json"), "xdg_dsh_config", "DeepSeek Harness"),
            (home.join(".gemini").join("settings.json"), "gemini_settings", "Gemini CLI 配置"),
        ];

        for (path, tag, origin) in json_candidates {
            if path.exists() {
                extract_secrets_from_json_file(&path, tag, origin, &mut discovered);
            }
        }

        if let Some(app_cfg) = dirs::config_dir() {
            for (rel, tag, origin) in [
                ("dsh\\settings.json", "appdata_dsh_settings", "DeepSeek Harness"),
                ("dsh\\config.json", "appdata_dsh_config", "DeepSeek Harness"),
                ("deepseek-harness\\config.json", "appdata_dsh2_config", "DeepSeek Harness"),
            ] {
                let path = app_cfg.join(rel);
                if path.exists() {
                    extract_secrets_from_json_file(&path, tag, origin, &mut discovered);
                }
            }
        }

        let dotenv_candidates: Vec<(PathBuf, &str, &str)> = vec![
            (home.join(".dsh").join(".env"), "dsh_env", "DeepSeek Harness .env"),
            (home.join(".deepseek").join(".env"), "deepseek_env", "DeepSeek .env"),
            (home.join(".gemini").join(".env"), "gemini_env", "Gemini .env"),
        ];
        for (path, tag, origin) in dotenv_candidates {
            if path.exists() {
                extract_secrets_from_dotenv_file(&path, tag, origin, &mut discovered);
            }
        }
    }

    // 按 (provider + secret_value) 去重，避免同一密钥在环境变量和配置文件里重复展示
    let mut seen: HashSet<String> = HashSet::new();
    discovered
        .into_iter()
        .filter(|item| seen.insert(format!("{}:{}", item.suggested_provider, item.secret_value)))
        .collect()
}

#[tauri::command]
pub async fn probe_local_environment() -> Result<LocalProbeResult, String> {
    tokio::task::spawn_blocking(probe_local_environment_sync)
        .await
        .map_err(|e| format!("本机探测任务异常: {e}"))?
}

fn probe_local_environment_sync() -> Result<LocalProbeResult, String> {
    let secrets = discover_all_local_secrets();
    let env_vars: Vec<DetectedEnvVar> = secrets
        .into_iter()
        .map(|s| DetectedEnvVar {
            env_name: s.env_name,
            suggested_provider: s.suggested_provider,
            label: s.label,
            masked_preview: mask_secret(&s.secret_value),
            base_url: s.base_url,
            source_note: s.source_note,
            import_source_id: s.import_source_id,
        })
        .collect();

    let mut local_tools = Vec::new();
    if let Some(home) = dirs::home_dir() {
        // 1. 检测 Claude Code 日志目录
        let claude_projects = home.join(".claude").join("projects");
        if claude_projects.exists() {
            let mut files = Vec::new();
            collect_files_with_ext(&claude_projects, "jsonl", 30, &mut files);
            let has_oauth = home.join(".claude").join(".credentials.json").exists();
            let detail = format!(
                "近 30 天发现 {} 个会话日志{}",
                files.len(),
                if has_oauth { " · 含 OAuth 登录态" } else { "" }
            );
            local_tools.push(DetectedToolDir {
                tool_id: "claude_code_dir".to_string(),
                suggested_provider: "claude_code".to_string(),
                label: "Claude Code 本地用量".to_string(),
                path: claude_projects.to_string_lossy().to_string(),
                detail,
            });
        }

        // 2. 检测 Antigravity 本地会话日志目录（O(会话数) 极速检查，不递归临时文件）
        let agy_brain = home.join(".gemini").join("antigravity").join("brain");
        if agy_brain.exists() {
            let transcripts = collect_antigravity_transcripts(&agy_brain, 30);
            local_tools.push(DetectedToolDir {
                tool_id: "antigravity_dir".to_string(),
                suggested_provider: "antigravity".to_string(),
                label: "Antigravity 本地用量".to_string(),
                path: agy_brain.to_string_lossy().to_string(),
                detail: format!("近 30 天发现 {} 个 Antigravity 会话日志", transcripts.len()),
            });
        }

        // 3. 检测 Gemini CLI 本地目录（仅当存在 Gemini CLI 配置文件或 tmp 会话时单独提示）
        let gemini_dir = home.join(".gemini");
        if gemini_dir.exists() {
            let has_oauth = gemini_dir.join("oauth_creds.json").exists();
            let has_settings = gemini_dir.join("settings.json").exists();
            let has_tmp = gemini_dir.join("tmp").exists();
            if has_oauth || has_settings || has_tmp {
                let mut parts = Vec::new();
                if has_oauth {
                    parts.push("OAuth 登录态");
                }
                if has_settings {
                    parts.push("settings.json");
                }
                if has_tmp {
                    parts.push("本地会话");
                }
                local_tools.push(DetectedToolDir {
                    tool_id: "gemini_cli_dir".to_string(),
                    suggested_provider: "gemini_cli".to_string(),
                    label: "Gemini CLI 本地追踪".to_string(),
                    path: gemini_dir.to_string_lossy().to_string(),
                    detail: format!("检测到 {}", parts.join(" + ")),
                });
            }
        }

        // 4. 检测 OpenAI Codex CLI 会话日志目录
        let codex_sessions = home.join(".codex").join("sessions");
        if codex_sessions.exists() {
            let mut files = Vec::new();
            collect_files_with_ext(&codex_sessions, "jsonl", 30, &mut files);
            local_tools.push(DetectedToolDir {
                tool_id: "codex_cli_dir".to_string(),
                suggested_provider: "codex_cli".to_string(),
                label: "Codex CLI 本地用量".to_string(),
                path: codex_sessions.to_string_lossy().to_string(),
                detail: format!("近 30 天发现 {} 个 Codex 会话日志", files.len()),
            });
        }

        // 5. 检测 Qwen CLI 本地目录：~/.qwen/usage 下的 token-usage-*.jsonl，或 ~/.qwen/settings.json
        let qwen_dir = home.join(".qwen");
        let qwen_usage_dir = qwen_dir.join("usage");
        let qwen_token_logs = if qwen_usage_dir.exists() {
            collect_qwen_token_usage_files(&qwen_usage_dir)
        } else {
            Vec::new()
        };
        let has_qwen_settings = qwen_dir.join("settings.json").exists();
        if !qwen_token_logs.is_empty() || has_qwen_settings {
            let mut parts = Vec::new();
            if !qwen_token_logs.is_empty() {
                parts.push(format!("{} 个 token-usage 日志", qwen_token_logs.len()));
            }
            if has_qwen_settings {
                parts.push("settings.json".to_string());
            }
            let detected_path = if qwen_usage_dir.exists() {
                &qwen_usage_dir
            } else {
                &qwen_dir
            };
            local_tools.push(DetectedToolDir {
                tool_id: "qwen_cli_dir".to_string(),
                suggested_provider: "qwen_cli".to_string(),
                label: "Qwen Code 本地用量".to_string(),
                path: detected_path.to_string_lossy().to_string(),
                detail: format!("检测到 {}", parts.join(" + ")),
            });
        }
    }

    // 6. 检测阿里云百炼官方 CLI (bl)，用于查询个人版 Token Plan 官方 5h/周/月剩余百分比
    if let Some(bl_path) = crate::commands::bailian::detect_bailian_cli_path(None) {
        local_tools.push(DetectedToolDir {
            tool_id: "bailian_cli_bin".to_string(),
            suggested_provider: "qwen_token_plan".to_string(),
            label: "千问 Token Plan 官方额度".to_string(),
            path: bl_path.to_string_lossy().to_string(),
            detail: "检测到阿里云百炼 CLI (bl)，可拉取 5h/周/月官方精确百分比".to_string(),
        });
    }

    Ok(LocalProbeResult {
        env_vars,
        local_tools,
    })
}

#[tauri::command]
pub fn read_env_var_value(env_name: String) -> Result<Option<String>, String> {
    let allowed = ALLOWED_ENV_VARS
        .iter()
        .any(|(name, _, _)| *name == env_name.as_str());
    if !allowed {
        return Err(format!("拒绝读取未在白名单内的环境变量: {env_name}"));
    }
    Ok(std::env::var(&env_name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

/// 由 Rust 侧直接将用户勾选授权的探测来源安全写入 Windows 凭据管理器（前端无需接触明文）
#[tauri::command]
pub fn import_detected_secret(import_source_id: String, secret_ref: String) -> Result<bool, String> {
    let all = discover_all_local_secrets();
    let Some(found) = all
        .into_iter()
        .find(|item| item.import_source_id == import_source_id)
    else {
        return Ok(false);
    };
    secret_set(secret_ref, found.secret_value)?;
    Ok(true)
}

/// 根据模型名估算 Anthropic 官方标准价格（美元 / 百万 token）
fn estimate_claude_cost_usd(
    model: &str,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
) -> f64 {
    let m = model.to_lowercase();
    let (in_rate, out_rate, cr_rate, cw_rate) = if m.contains("opus") {
        (15.0, 75.0, 1.5, 18.75)
    } else if m.contains("haiku") {
        (0.8, 4.0, 0.08, 1.0)
    } else {
        (3.0, 15.0, 0.3, 3.75)
    };
    (input as f64 * in_rate
        + output as f64 * out_rate
        + cache_read as f64 * cr_rate
        + cache_write as f64 * cw_rate)
        / 1_000_000.0
}

/// 检测 Claude Code ~/.claude/settings.json 中配置的实际后端（如 DeepSeek API / 自定义中转 / 官方 Anthropic）
fn detect_claude_code_backend() -> (String, Option<String>) {
    let mut base_url = std::env::var("ANTHROPIC_BASE_URL").ok();
    let mut model = std::env::var("ANTHROPIC_MODEL").ok();

    if let Some(home) = dirs::home_dir() {
        let settings_path = home.join(".claude").join("settings.json");
        if let Ok(raw) = fs::read_to_string(&settings_path) {
            if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                if let Some(env_obj) = v.get("env").and_then(Value::as_object) {
                    if let Some(u) = env_obj
                        .get("ANTHROPIC_BASE_URL")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        base_url = Some(u.to_string());
                    }
                    if let Some(m) = env_obj
                        .get("ANTHROPIC_MODEL")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        model = Some(m.to_string());
                    }
                }
            }
        }
    }

    let url_lower = base_url.as_deref().unwrap_or("").to_lowercase();
    let model_lower = model.as_deref().unwrap_or("").to_lowercase();
    let provider = if url_lower.contains("deepseek") || model_lower.contains("deepseek") {
        "deepseek".to_string()
    } else if !url_lower.is_empty() && !url_lower.contains("anthropic.com") {
        "custom_api".to_string()
    } else {
        "anthropic".to_string()
    };

    (provider, model)
}

#[tauri::command]
pub async fn scan_claude_code_usage(
    custom_dir: Option<String>,
) -> Result<ClaudeCodeUsageReport, String> {
    tokio::task::spawn_blocking(move || scan_claude_code_usage_sync(custom_dir))
        .await
        .map_err(|e| format!("扫描 Claude Code 日志异常: {e}"))?
}

fn scan_claude_code_usage_sync(custom_dir: Option<String>) -> Result<ClaudeCodeUsageReport, String> {
    let (mut backend_provider, mut backend_model) = detect_claude_code_backend();

    let base_dir = match custom_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join(".claude")
            .join("projects"),
    };

    if !base_dir.exists() {
        return Ok(ClaudeCodeUsageReport {
            found: false,
            base_dir: base_dir.to_string_lossy().to_string(),
            scanned_files: 0,
            backend_provider,
            backend_model,
            window_5h_requests: 0,
            window_5h_tokens: 0,
            window_5h_cost_usd: 0.0,
            window_5h_reset_at: None,
            today_requests: 0,
            today_tokens: 0,
            today_cost_usd: 0.0,
            week_requests: 0,
            week_tokens: 0,
            week_cost_usd: 0.0,
            daily: Vec::new(),
            note: "未在本机找到 Claude Code 日志目录（~/.claude/projects）".to_string(),
        });
    }

    let mut files = Vec::new();
    collect_files_with_ext(&base_dir, "jsonl", 8, &mut files);

    let now_utc = Utc::now();
    let now_local = Local::now();
    let cutoff_5h = now_utc - Duration::hours(5);
    let cutoff_7d = now_utc - Duration::days(7);
    let today_str = now_local.format("%Y-%m-%d").to_string();

    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut daily_map: BTreeMap<String, DailyTokenUsage> = BTreeMap::new();

    for i in (0..7).rev() {
        let d = (now_local - Duration::days(i)).format("%Y-%m-%d").to_string();
        daily_map.insert(
            d.clone(),
            DailyTokenUsage {
                date: d,
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                estimated_cost_usd: 0.0,
            },
        );
    }

    let mut window_5h_requests = 0u64;
    let mut window_5h_tokens = 0u64;
    let mut window_5h_cost = 0.0f64;
    let mut earliest_5h: Option<DateTime<Utc>> = None;

    for file_path in &files {
        let Ok(file) = File::open(file_path) else {
            continue;
        };
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("\"usage\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(ts_str) = v.get("timestamp").and_then(Value::as_str) else {
                continue;
            };
            let Ok(ts_fixed) = DateTime::parse_from_rfc3339(ts_str) else {
                continue;
            };
            let ts_utc = ts_fixed.with_timezone(&Utc);
            if ts_utc < cutoff_7d {
                continue;
            }

            let message = v.get("message");
            let usage = message
                .and_then(|m| m.get("usage"))
                .or_else(|| v.get("usage"));
            let Some(usage) = usage else {
                continue;
            };

            if let Some(msg_id) = message
                .and_then(|m| m.get("id"))
                .and_then(Value::as_str)
                .or_else(|| v.get("requestId").and_then(Value::as_str))
            {
                if !seen_ids.insert(msg_id.to_string()) {
                    continue;
                }
            }

            let input = usage
                .get("input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let output = usage
                .get("output_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let cache_read = usage
                .get("cache_read_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let cache_write = usage
                .get("cache_creation_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total_tokens = input + output + cache_read + cache_write;
            if total_tokens == 0 {
                continue;
            }

            let model = message
                .and_then(|m| m.get("model"))
                .and_then(Value::as_str)
                .unwrap_or("claude-sonnet");
            if model.to_lowercase().contains("deepseek") {
                backend_provider = "deepseek".to_string();
                backend_model = Some(model.to_string());
            } else if backend_model.is_none() {
                backend_model = Some(model.to_string());
            }
            let cost = estimate_claude_cost_usd(model, input, output, cache_read, cache_write);

            if ts_utc >= cutoff_5h {
                window_5h_requests += 1;
                window_5h_tokens += total_tokens;
                window_5h_cost += cost;
                earliest_5h = Some(match earliest_5h {
                    Some(prev) => prev.min(ts_utc),
                    None => ts_utc,
                });
            }

            let local_date = ts_utc.with_timezone(&Local).format("%Y-%m-%d").to_string();
            if let Some(entry) = daily_map.get_mut(&local_date) {
                entry.requests += 1;
                entry.input_tokens += input;
                entry.output_tokens += output;
                entry.cache_read_tokens += cache_read;
                entry.cache_write_tokens += cache_write;
                entry.estimated_cost_usd += cost;
            }
        }
    }

    let today_entry = daily_map.get(&today_str);
    let today_requests = today_entry.map(|e| e.requests).unwrap_or(0);
    let today_tokens = today_entry
        .map(|e| e.input_tokens + e.output_tokens + e.cache_read_tokens + e.cache_write_tokens)
        .unwrap_or(0);
    let today_cost = today_entry.map(|e| e.estimated_cost_usd).unwrap_or(0.0);

    let mut week_requests = 0u64;
    let mut week_tokens = 0u64;
    let mut week_cost = 0.0f64;
    let daily: Vec<DailyTokenUsage> = daily_map
        .into_values()
        .map(|mut item| {
            week_requests += item.requests;
            week_tokens += item.input_tokens
                + item.output_tokens
                + item.cache_read_tokens
                + item.cache_write_tokens;
            week_cost += item.estimated_cost_usd;
            item.estimated_cost_usd = (item.estimated_cost_usd * 10_000.0).round() / 10_000.0;
            item
        })
        .collect();

    let window_5h_reset_at = earliest_5h.map(|t| (t + Duration::hours(5)).to_rfc3339());

    Ok(ClaudeCodeUsageReport {
        found: true,
        base_dir: base_dir.to_string_lossy().to_string(),
        scanned_files: files.len(),
        backend_provider,
        backend_model,
        window_5h_requests,
        window_5h_tokens,
        window_5h_cost_usd: (window_5h_cost * 10_000.0).round() / 10_000.0,
        window_5h_reset_at,
        today_requests,
        today_tokens,
        today_cost_usd: (today_cost * 10_000.0).round() / 10_000.0,
        week_requests,
        week_tokens,
        week_cost_usd: (week_cost * 10_000.0).round() / 10_000.0,
        daily,
        note: "数据来自本机 ~/.claude/projects 会话日志只读统计".to_string(),
    })
}

#[tauri::command]
pub async fn scan_gemini_cli_usage(
    custom_dir: Option<String>,
) -> Result<GeminiCliUsageReport, String> {
    tokio::task::spawn_blocking(move || scan_gemini_cli_usage_sync(custom_dir))
        .await
        .map_err(|e| format!("扫描 Gemini CLI 日志异常: {e}"))?
}

fn scan_gemini_cli_usage_sync(custom_dir: Option<String>) -> Result<GeminiCliUsageReport, String> {
    let base_dir = match custom_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join(".gemini"),
    };

    if !base_dir.exists() {
        return Ok(GeminiCliUsageReport {
            found: false,
            base_dir: base_dir.to_string_lossy().to_string(),
            auth_type: "unknown".to_string(),
            default_model: None,
            oauth_logged_in: false,
            oauth_expiry_at: None,
            today_requests: 0,
            today_tokens: 0,
            week_requests: 0,
            week_tokens: 0,
            daily_limit_hint: 1000,
            scanned_sessions: 0,
            note: "未在本机找到 ~/.gemini 目录".to_string(),
        });
    }

    let mut auth_type = if base_dir.join("antigravity").exists() {
        "antigravity".to_string()
    } else {
        "unknown".to_string()
    };
    let mut default_model: Option<String> = None;

    let settings_path = base_dir.join("settings.json");
    if let Ok(content) = fs::read_to_string(&settings_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&content) {
            if let Some(auth) = v
                .get("selectedAuthType")
                .and_then(Value::as_str)
                .or_else(|| {
                    v.get("security")
                        .and_then(|s| s.get("auth"))
                        .and_then(|a| a.get("selectedType"))
                        .and_then(Value::as_str)
                })
            {
                auth_type = auth.to_string();
            }
            if let Some(model) = v
                .get("model")
                .and_then(|m| m.get("name"))
                .and_then(Value::as_str)
                .or_else(|| v.get("model").and_then(Value::as_str))
            {
                default_model = Some(model.to_string());
            }
        }
    }

    let oauth_path = base_dir.join("oauth_creds.json");
    let mut oauth_logged_in = false;
    let mut oauth_expiry_at = None;
    if let Ok(content) = fs::read_to_string(&oauth_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&content) {
            oauth_logged_in = v.get("access_token").is_some() || v.get("refresh_token").is_some();
            if let Some(exp_ms) = v.get("expiry_date").and_then(Value::as_i64) {
                if let Some(dt) = DateTime::from_timestamp_millis(exp_ms) {
                    oauth_expiry_at = Some(dt.to_rfc3339());
                }
            }
        }
    }

    let now_local = Local::now();
    let today_str = now_local.format("%Y-%m-%d").to_string();
    let mut today_requests = 0u64;
    let mut today_tokens = 0u64;
    let mut week_requests = 0u64;
    let mut week_tokens = 0u64;
    let mut scanned_sessions = 0usize;

    // 1. 扫描 Gemini CLI ~/.gemini/tmp 会话
    let mut session_files = Vec::new();
    let tmp_dir = base_dir.join("tmp");
    if tmp_dir.exists() {
        collect_files_with_ext(&tmp_dir, "json", 7, &mut session_files);
    }

    for path in &session_files {
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<Value>(&content) else {
            continue;
        };
        let Some(messages) = v.get("messages").and_then(Value::as_array) else {
            continue;
        };
        scanned_sessions += 1;

        let file_is_today = fs::metadata(path)
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|st| {
                let dt: DateTime<Local> = st.into();
                dt.format("%Y-%m-%d").to_string() == today_str
            })
            .unwrap_or(false);

        for msg in messages {
            let role = msg
                .get("type")
                .or_else(|| msg.get("role"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if role != "gemini" && role != "model" && role != "assistant" {
                continue;
            }
            let msg_is_today = msg
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d").to_string() == today_str)
                .unwrap_or(file_is_today);

            let tokens = msg
                .get("tokens")
                .map(|t| {
                    let i = t.get("input").and_then(Value::as_u64).unwrap_or(0);
                    let o = t.get("output").and_then(Value::as_u64).unwrap_or(0);
                    let c = t.get("cached").and_then(Value::as_u64).unwrap_or(0);
                    let th = t.get("thoughts").and_then(Value::as_u64).unwrap_or(0);
                    i + o + c + th
                })
                .unwrap_or(0);

            week_requests += 1;
            week_tokens += tokens;
            if msg_is_today {
                today_requests += 1;
                today_tokens += tokens;
            }
        }
    }

    // 2. 若未扫到 Gemini CLI 日志但存在 Antigravity brain 会话记录，统计本地会话轮次
    let agy_brain = base_dir.join("antigravity").join("brain");
    if scanned_sessions == 0 && agy_brain.exists() {
        let agy_logs = collect_antigravity_transcripts(&agy_brain, 7);
        for path in &agy_logs {
            scanned_sessions += 1;
            let file_is_today = fs::metadata(path)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(|st| {
                    let dt: DateTime<Local> = st.into();
                    dt.format("%Y-%m-%d").to_string() == today_str
                })
                .unwrap_or(false);
            if let Ok(file) = File::open(path) {
                let reader = BufReader::new(file);
                for line in reader.lines().map_while(Result::ok) {
                    if !line.contains("\"assistant\"") && !line.contains("\"model\"") {
                        continue;
                    }
                    week_requests += 1;
                    if file_is_today {
                        today_requests += 1;
                    }
                }
            }
        }
    }

    let daily_limit_hint = if auth_type.contains("enterprise") {
        2000
    } else if auth_type.contains("standard") {
        1500
    } else {
        1000
    };

    let note = if scanned_sessions == 0 {
        "已检测到 ~/.gemini；暂未发现近 7 天本地会话日志".to_string()
    } else if auth_type == "antigravity" {
        format!("已只读统计近 7 天 {scanned_sessions} 个 Antigravity 会话轮次（参考上限可自定义）")
    } else {
        format!("已只读解析 {scanned_sessions} 个本机 Gemini 会话文件（上限为参考值，可自定义）")
    };

    Ok(GeminiCliUsageReport {
        found: true,
        base_dir: base_dir.to_string_lossy().to_string(),
        auth_type,
        default_model,
        oauth_logged_in,
        oauth_expiry_at,
        today_requests,
        today_tokens,
        week_requests,
        week_tokens,
        daily_limit_hint,
        scanned_sessions,
        note,
    })
}

#[tauri::command]
pub async fn scan_antigravity_usage(
    custom_dir: Option<String>,
) -> Result<AntigravityUsageReport, String> {
    tokio::task::spawn_blocking(move || scan_antigravity_usage_sync(custom_dir))
        .await
        .map_err(|e| format!("扫描 Antigravity 日志异常: {e}"))?
}

fn scan_antigravity_usage_sync(
    custom_dir: Option<String>,
) -> Result<AntigravityUsageReport, String> {
    let base_dir = match custom_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join(".gemini")
            .join("antigravity")
            .join("brain"),
    };

    if !base_dir.exists() {
        return Ok(AntigravityUsageReport {
            found: false,
            base_dir: base_dir.to_string_lossy().to_string(),
            scanned_sessions: 0,
            window_5h_requests: 0,
            window_5h_tokens: 0,
            window_5h_reset_at: None,
            today_requests: 0,
            today_tokens: 0,
            week_requests: 0,
            week_tokens: 0,
            daily: Vec::new(),
            note: "未在本机找到 Antigravity 会话日志目录（~/.gemini/antigravity/brain）".to_string(),
        });
    }

    let transcripts = collect_antigravity_transcripts(&base_dir, 8);

    let now_utc = Utc::now();
    let now_local = Local::now();
    let cutoff_5h = now_utc - Duration::hours(5);
    let cutoff_7d = now_utc - Duration::days(7);
    let today_str = now_local.format("%Y-%m-%d").to_string();

    let mut daily_map: BTreeMap<String, DailyTokenUsage> = BTreeMap::new();
    for i in (0..7).rev() {
        let d = (now_local - Duration::days(i)).format("%Y-%m-%d").to_string();
        daily_map.insert(
            d.clone(),
            DailyTokenUsage {
                date: d,
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                estimated_cost_usd: 0.0,
            },
        );
    }

    let mut window_5h_requests = 0u64;
    let mut window_5h_tokens = 0u64;
    let mut earliest_5h: Option<DateTime<Utc>> = None;

    for path in &transcripts {
        let Ok(file) = File::open(path) else {
            continue;
        };
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("\"PLANNER_RESPONSE\"") && !line.contains("\"output_tokens\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if v.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE") {
                continue;
            }
            let Some(ts_str) = v.get("created_at").and_then(Value::as_str) else {
                continue;
            };
            let Ok(ts_fixed) = DateTime::parse_from_rfc3339(ts_str) else {
                continue;
            };
            let ts_utc = ts_fixed.with_timezone(&Utc);
            if ts_utc < cutoff_7d {
                continue;
            }

            let input = v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let output = v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cache_read = v
                .get("cache_read_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total_tokens = input + output + cache_read;

            if ts_utc >= cutoff_5h {
                window_5h_requests += 1;
                window_5h_tokens += total_tokens;
                earliest_5h = Some(match earliest_5h {
                    Some(prev) => prev.min(ts_utc),
                    None => ts_utc,
                });
            }

            let local_date = ts_utc.with_timezone(&Local).format("%Y-%m-%d").to_string();
            if let Some(entry) = daily_map.get_mut(&local_date) {
                entry.requests += 1;
                entry.input_tokens += input;
                entry.output_tokens += output;
                entry.cache_read_tokens += cache_read;
            }
        }
    }

    let today_entry = daily_map.get(&today_str);
    let today_requests = today_entry.map(|e| e.requests).unwrap_or(0);
    let today_tokens = today_entry
        .map(|e| {
            e.input_tokens
                .saturating_add(e.output_tokens)
                .saturating_add(e.cache_read_tokens)
        })
        .unwrap_or(0);

    let mut week_requests = 0u64;
    let mut week_tokens = 0u64;
    let daily: Vec<DailyTokenUsage> = daily_map
        .into_values()
        .map(|item| {
            week_requests += item.requests;
            week_tokens += item.input_tokens + item.output_tokens + item.cache_read_tokens;
            item
        })
        .collect();

    let window_5h_reset_at = earliest_5h.map(|t| (t + Duration::hours(5)).to_rfc3339());

    Ok(AntigravityUsageReport {
        found: true,
        base_dir: base_dir.to_string_lossy().to_string(),
        scanned_sessions: transcripts.len(),
        window_5h_requests,
        window_5h_tokens,
        window_5h_reset_at,
        today_requests,
        today_tokens,
        week_requests,
        week_tokens,
        daily,
        note: "来自本机 Antigravity 会话日志只读统计（官方剩余配额百分比暂未提供外部 API）"
            .to_string(),
    })
}

#[tauri::command]
pub async fn scan_codex_cli_usage(
    custom_dir: Option<String>,
) -> Result<CodexCliUsageReport, String> {
    tokio::task::spawn_blocking(move || scan_codex_cli_usage_sync(custom_dir))
        .await
        .map_err(|e| format!("扫描 Codex CLI 日志异常: {e}"))?
}

fn scan_codex_cli_usage_sync(custom_dir: Option<String>) -> Result<CodexCliUsageReport, String> {
    let base_dir = match custom_dir.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join(".codex")
            .join("sessions"),
    };

    if !base_dir.exists() {
        return Ok(CodexCliUsageReport {
            found: false,
            base_dir: base_dir.to_string_lossy().to_string(),
            scanned_sessions: 0,
            window_5h_requests: 0,
            window_5h_tokens: 0,
            window_5h_reset_at: None,
            today_requests: 0,
            today_tokens: 0,
            week_requests: 0,
            week_tokens: 0,
            daily: Vec::new(),
            note: "未在本机找到 Codex CLI 会话日志目录（~/.codex/sessions）".to_string(),
        });
    }

    let mut files = Vec::new();
    collect_files_with_ext(&base_dir, "jsonl", 8, &mut files);

    let now_utc = Utc::now();
    let now_local = Local::now();
    let cutoff_5h = now_utc - Duration::hours(5);
    let cutoff_7d = now_utc - Duration::days(7);
    let today_str = now_local.format("%Y-%m-%d").to_string();

    let mut daily_map: BTreeMap<String, DailyTokenUsage> = BTreeMap::new();
    for i in (0..7).rev() {
        let d = (now_local - Duration::days(i)).format("%Y-%m-%d").to_string();
        daily_map.insert(
            d.clone(),
            DailyTokenUsage {
                date: d,
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                estimated_cost_usd: 0.0,
            },
        );
    }

    let mut window_5h_requests = 0u64;
    let mut window_5h_tokens = 0u64;
    let mut earliest_5h: Option<DateTime<Utc>> = None;

    for path in &files {
        let Ok(file) = File::open(path) else {
            continue;
        };
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("token_count") && !line.contains("last_token_usage") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(ts_str) = v.get("timestamp").and_then(Value::as_str) else {
                continue;
            };
            let Ok(ts_fixed) = DateTime::parse_from_rfc3339(ts_str) else {
                continue;
            };
            let ts_utc = ts_fixed.with_timezone(&Utc);
            if ts_utc < cutoff_7d {
                continue;
            }

            let usage = v
                .get("payload")
                .and_then(|p| p.get("info"))
                .and_then(|i| i.get("last_token_usage"))
                .or_else(|| v.get("info").and_then(|i| i.get("last_token_usage")));
            let Some(u) = usage else {
                continue;
            };

            let input = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cached = u
                .get("cached_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let output = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            let reasoning = u
                .get("reasoning_output_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total_tokens = input + cached + output + reasoning;
            if total_tokens == 0 {
                continue;
            }

            if ts_utc >= cutoff_5h {
                window_5h_requests += 1;
                window_5h_tokens += total_tokens;
                earliest_5h = Some(match earliest_5h {
                    Some(prev) => prev.min(ts_utc),
                    None => ts_utc,
                });
            }

            let local_date = ts_utc.with_timezone(&Local).format("%Y-%m-%d").to_string();
            if let Some(entry) = daily_map.get_mut(&local_date) {
                entry.requests += 1;
                entry.input_tokens += input;
                entry.output_tokens += output + reasoning;
                entry.cache_read_tokens += cached;
            }
        }
    }

    let today_entry = daily_map.get(&today_str);
    let today_requests = today_entry.map(|e| e.requests).unwrap_or(0);
    let today_tokens = today_entry
        .map(|e| {
            e.input_tokens
                .saturating_add(e.output_tokens)
                .saturating_add(e.cache_read_tokens)
        })
        .unwrap_or(0);

    let mut week_requests = 0u64;
    let mut week_tokens = 0u64;
    let daily: Vec<DailyTokenUsage> = daily_map
        .into_values()
        .map(|item| {
            week_requests += item.requests;
            week_tokens += item.input_tokens + item.output_tokens + item.cache_read_tokens;
            item
        })
        .collect();

    let window_5h_reset_at = earliest_5h.map(|t| (t + Duration::hours(5)).to_rfc3339());

    Ok(CodexCliUsageReport {
        found: true,
        base_dir: base_dir.to_string_lossy().to_string(),
        scanned_sessions: files.len(),
        window_5h_requests,
        window_5h_tokens,
        window_5h_reset_at,
        today_requests,
        today_tokens,
        week_requests,
        week_tokens,
        daily,
        note: "来自本机 ~/.codex/sessions 会话日志只读统计".to_string(),
    })
}

#[tauri::command]
pub async fn scan_qwen_cli_usage(
    custom_dir: Option<String>,
) -> Result<QwenCliUsageReport, String> {
    tokio::task::spawn_blocking(move || scan_qwen_cli_usage_sync(custom_dir))
        .await
        .map_err(|e| format!("扫描 Qwen Code 日志异常: {e}"))?
}

fn expand_tilde_path(raw: &str, home: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

fn scan_qwen_cli_usage_sync(custom_dir: Option<String>) -> Result<QwenCliUsageReport, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;

    // 路径兼容：支持 ~ 展开，允许传入 ~/.qwen、~/.qwen/usage，或直接包含 token-usage-*.jsonl 的目录
    let (qwen_root, usage_dir) = match custom_dir.filter(|s| !s.trim().is_empty()) {
        Some(raw) => {
            let p = expand_tilde_path(&raw, &home);
            let is_usage_dir_name = p
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case("usage"))
                .unwrap_or(false);
            if is_usage_dir_name || !collect_qwen_token_usage_files(&p).is_empty() {
                let root = p
                    .parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| p.clone());
                (root, p)
            } else {
                let usage = p.join("usage");
                (p, usage)
            }
        }
        None => {
            let root = home.join(".qwen");
            let usage = root.join("usage");
            (root, usage)
        }
    };

    if !qwen_root.exists() && !usage_dir.exists() {
        return Ok(QwenCliUsageReport {
            found: false,
            base_dir: usage_dir.to_string_lossy().to_string(),
            scanned_files: 0,
            default_model: None,
            usage_statistics_enabled: None,
            window_5h_requests: 0,
            window_5h_tokens: 0,
            window_5h_reset_at: None,
            today_requests: 0,
            today_tokens: 0,
            week_requests: 0,
            week_tokens: 0,
            month_requests: 0,
            month_tokens: 0,
            daily: Vec::new(),
            note: format!("未在本机找到 Qwen Code 目录（{}）", usage_dir.display()),
        });
    }

    // 严格隐私白名单：只读 settings.json 中的默认模型与用量统计开关，绝不触碰任何凭据字段
    let mut default_model: Option<String> = None;
    let mut usage_statistics_enabled: Option<bool> = None;
    if let Ok(raw) = fs::read_to_string(qwen_root.join("settings.json")) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            usage_statistics_enabled = v
                .get("privacy")
                .and_then(|p| p.get("usageStatisticsEnabled"))
                .and_then(Value::as_bool);
            default_model = v
                .get("model")
                .and_then(|m| m.get("name"))
                .and_then(Value::as_str)
                .or_else(|| v.get("model").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
    }

    let now_utc = Utc::now();
    let now_local = Local::now();
    let cutoff_5h = now_utc - Duration::hours(5);
    let today_str = now_local.format("%Y-%m-%d").to_string();
    let current_month_str = now_local.format("%Y-%m").to_string();

    // 只精确扫描当月与上月两个按月日志文件，绝不读取 usage_record.jsonl
    let cur_year = now_local.year();
    let cur_month = now_local.month();
    let (prev_year, prev_month) = if cur_month == 1 {
        (cur_year - 1, 12)
    } else {
        (cur_year, cur_month - 1)
    };
    let cur_file = format!("token-usage-{cur_year:04}-{cur_month:02}.jsonl");
    let prev_file = format!("token-usage-{prev_year:04}-{prev_month:02}.jsonl");

    let mut files: Vec<PathBuf> = Vec::new();
    for name in [cur_file, prev_file] {
        let path = usage_dir.join(&name);
        if path.is_file() {
            files.push(path);
        }
    }

    let mut daily_map: BTreeMap<String, DailyTokenUsage> = BTreeMap::new();
    for i in (0..7).rev() {
        let d = (now_local - Duration::days(i)).format("%Y-%m-%d").to_string();
        daily_map.insert(
            d.clone(),
            DailyTokenUsage {
                date: d,
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                estimated_cost_usd: 0.0,
            },
        );
    }

    let mut window_5h_requests = 0u64;
    let mut window_5h_tokens = 0u64;
    let mut earliest_5h: Option<DateTime<Utc>> = None;
    let mut month_requests = 0u64;
    let mut month_tokens = 0u64;
    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut last_seen_model: Option<String> = None;

    for path in &files {
        let Ok(file) = File::open(path) else {
            continue;
        };
        let reader = BufReader::new(file);
        for line in reader.lines().filter_map(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };

            let Some(ts_str) = v
                .get("timestamp")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let Ok(ts_fixed) = DateTime::parse_from_rfc3339(ts_str) else {
                continue;
            };
            let ts_utc = ts_fixed.with_timezone(&Utc);
            let ts_local = ts_utc.with_timezone(&Local);

            let input = v.get("inputTokens").and_then(Value::as_u64).unwrap_or(0);
            let output = v.get("outputTokens").and_then(Value::as_u64).unwrap_or(0);
            let cached = v.get("cachedTokens").and_then(Value::as_u64).unwrap_or(0);
            let raw_total = v.get("totalTokens").and_then(Value::as_u64).unwrap_or(0);
            // cachedTokens 已包含在 inputTokens 内，thoughtsTokens 已包含在 outputTokens 内；
            // totalTokens 与 input+output 取较大值，避免异常日志导致日合计大于月合计
            let sum_io = input.saturating_add(output);
            let total_tokens = raw_total.max(sum_io);
            if total_tokens == 0 {
                continue;
            }

            // 确认时间戳与用量合法后再登记去重键，避免坏行提前占坑导致后续合法记录被误跳
            let id = v
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let execution_id = v
                .get("executionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let dedup_key = if let Some(id) = id {
                Some(id.to_string())
            } else {
                execution_id.map(|exec| format!("{exec}|{ts_str}"))
            };
            if let Some(key) = dedup_key {
                if !seen_keys.insert(key) {
                    continue;
                }
            }

            if let Some(model) = v
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                last_seen_model = Some(model.to_string());
            }

            let record_month = v
                .get("localMonth")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| ts_local.format("%Y-%m").to_string());
            let record_date = v
                .get("localDate")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| ts_local.format("%Y-%m-%d").to_string());

            if record_month == current_month_str {
                month_requests += 1;
                month_tokens = month_tokens.saturating_add(total_tokens);
            }

            if ts_utc >= cutoff_5h {
                window_5h_requests += 1;
                window_5h_tokens = window_5h_tokens.saturating_add(total_tokens);
                earliest_5h = Some(match earliest_5h {
                    Some(prev) => prev.min(ts_utc),
                    None => ts_utc,
                });
            }

            // daily_map 仅预填充最近 7 个本地日历日，直接按日期归入即可
            if let Some(entry) = daily_map.get_mut(&record_date) {
                // 防缓存双算：inputTokens 已含 cachedTokens，拆出未缓存部分再合计
                let cache_read = cached.min(input);
                let uncached_in = input.saturating_sub(cache_read);
                let base_sum = uncached_in
                    .saturating_add(cache_read)
                    .saturating_add(output);
                let extra = total_tokens.saturating_sub(base_sum);
                entry.requests += 1;
                entry.input_tokens = entry.input_tokens.saturating_add(uncached_in);
                entry.cache_read_tokens = entry
                    .cache_read_tokens
                    .saturating_add(cache_read);
                entry.output_tokens = entry
                    .output_tokens
                    .saturating_add(output)
                    .saturating_add(extra);
            }
        }
    }

    if default_model.is_none() {
        default_model = last_seen_model;
    }

    let today_entry = daily_map.get(&today_str);
    let today_requests = today_entry.map(|e| e.requests).unwrap_or(0);
    let today_tokens = today_entry
        .map(|e| {
            e.input_tokens
                .saturating_add(e.output_tokens)
                .saturating_add(e.cache_read_tokens)
        })
        .unwrap_or(0);

    let mut week_requests = 0u64;
    let mut week_tokens = 0u64;
    let daily: Vec<DailyTokenUsage> = daily_map
        .into_values()
        .map(|item| {
            week_requests += item.requests;
            week_tokens = week_tokens
                .saturating_add(item.input_tokens)
                .saturating_add(item.output_tokens)
                .saturating_add(item.cache_read_tokens);
            item
        })
        .collect();

    let window_5h_reset_at = earliest_5h.map(|t| (t + Duration::hours(5)).to_rfc3339());

    let note = if usage_statistics_enabled == Some(false)
        && month_requests == 0
        && week_requests == 0
    {
        "检测到 ~/.qwen/settings.json 已关闭 usageStatisticsEnabled，请在 Qwen Code 设置中开启后再刷新"
            .to_string()
    } else {
        "来自本机 ~/.qwen/usage 按月日志只读统计（官方剩余订阅额度未通过普通 API 开放）".to_string()
    };

    Ok(QwenCliUsageReport {
        found: true,
        base_dir: usage_dir.to_string_lossy().to_string(),
        scanned_files: files.len(),
        default_model,
        usage_statistics_enabled,
        window_5h_requests,
        window_5h_tokens,
        window_5h_reset_at,
        today_requests,
        today_tokens,
        week_requests,
        week_tokens,
        month_requests,
        month_tokens,
        daily,
        note,
    })
}
