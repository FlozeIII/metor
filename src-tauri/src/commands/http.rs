use crate::commands::secrets::read_secret_internal;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method, Proxy};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestInput {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
    pub proxy_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponseOutput {
    pub status: u16,
    pub ok: bool,
    pub body: String,
    pub headers: HashMap<String, String>,
}

/// 将字符串中的 `{{SECRET:key}}` 替换为系统凭据库中的真实密钥，避免明文长期滞留前端
fn resolve_secret_placeholders(input: &str) -> Result<String, String> {
    let mut result = input.to_string();
    let prefix = "{{SECRET:";
    let suffix = "}}";

    while let Some(start) = result.find(prefix) {
        let rest = &result[start + prefix.len()..];
        let Some(end_offset) = rest.find(suffix) else {
            break;
        };
        let key = rest[..end_offset].trim();
        let secret = read_secret_internal(key)?
            .ok_or_else(|| format!("系统凭据库中未找到对应密钥 ({key})，请重新配置"))?;
        let full_end = start + prefix.len() + end_offset + suffix.len();
        result.replace_range(start..full_end, &secret);
    }

    Ok(result)
}

#[tauri::command]
pub async fn http_request(input: HttpRequestInput) -> Result<HttpResponseOutput, String> {
    let resolved_url = resolve_secret_placeholders(input.url.trim())?;
    if !resolved_url.starts_with("http://") && !resolved_url.starts_with("https://") {
        return Err("仅允许 http:// 或 https:// 协议请求".to_string());
    }

    let timeout = Duration::from_millis(input.timeout_ms.unwrap_or(15_000).clamp(1_000, 60_000));
    let mut client_builder = Client::builder()
        .timeout(timeout)
        .user_agent("Metor/0.1.0");

    if let Some(proxy_str) = input.proxy_url.as_deref().map(str::trim) {
        if !proxy_str.is_empty() {
            let proxy =
                Proxy::all(proxy_str).map_err(|e| format!("代理地址格式无效 ({proxy_str}): {e}"))?;
            client_builder = client_builder.proxy(proxy);
        }
    }

    let client = client_builder
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let method_str = input.method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let method = Method::from_bytes(method_str.as_bytes())
        .map_err(|_| format!("不支持的 HTTP 方法: {method_str}"))?;

    let mut header_map = HeaderMap::new();
    if let Some(raw_headers) = input.headers {
        for (k, v) in raw_headers {
            let resolved_val = resolve_secret_placeholders(&v)?;
            let name = HeaderName::from_bytes(k.trim().as_bytes())
                .map_err(|e| format!("无效的请求头名 {k}: {e}"))?;
            let value = HeaderValue::from_str(resolved_val.trim())
                .map_err(|e| format!("无效的请求头值 {k}: {e}"))?;
            header_map.insert(name, value);
        }
    }

    let mut req_builder = client.request(method, &resolved_url).headers(header_map);
    if let Some(body) = input.body {
        let resolved_body = resolve_secret_placeholders(&body)?;
        req_builder = req_builder.body(resolved_body);
    }

    let response = req_builder
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();
    let mut resp_headers = HashMap::new();
    for (k, v) in response.headers() {
        if let Ok(val_str) = v.to_str() {
            resp_headers.insert(k.as_str().to_lowercase(), val_str.to_string());
        }
    }
    let body = response
        .text()
        .await
        .map_err(|e| format!("读取响应内容失败: {e}"))?;

    Ok(HttpResponseOutput {
        status,
        ok,
        body,
        headers: resp_headers,
    })
}
