mod commands;

use commands::storage::{init_database, DbState};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Size, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const TRAY_ID: &str = "metor-tray";
const WIDGET_EXPANDED_W: f64 = 336.0;
const WIDGET_EXPANDED_H: f64 = 440.0;
const TOPBAR_PILL_W: f64 = 124.0;
const TOPBAR_PILL_H: f64 = 30.0;

/// Windows 11 原生 DWM Acrylic 瞬态弹窗毛玻璃与系统圆角（低版本系统或不支持时自动静默忽略）
#[cfg(target_os = "windows")]
fn apply_windows_backdrop(widget: &WebviewWindow, enable_acrylic: bool, dark: bool) {
    #[repr(C)]
    struct Margins {
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
        fn DwmExtendFrameIntoClientArea(hwnd: isize, p_mar_inset: *const Margins) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    // DWMSBT_NONE = 1, DWMSBT_TRANSIENTWINDOW (Acrylic 弹窗毛玻璃) = 3
    // DWMWCP_DONOTROUND = 1, DWMWCP_ROUND = 2
    let Ok(hwnd) = widget.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0 as isize;
    let dark_val: i32 = if dark { 1 } else { 0 };
    let corner_val: u32 = if enable_acrylic { 2 } else { 1 };
    let backdrop_val: u32 = if enable_acrylic { 3 } else { 1 };
    let margins = if enable_acrylic {
        Margins {
            left: -1,
            right: -1,
            top: -1,
            bottom: -1,
        }
    } else {
        Margins {
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
        }
    };

    unsafe {
        let _ = DwmExtendFrameIntoClientArea(raw_hwnd, &margins);
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_val as *const i32 as *const std::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner_val as *const u32 as *const std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            &backdrop_val as *const u32 as *const std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_backdrop(_widget: &WebviewWindow, _enable_acrylic: bool, _dark: bool) {}

fn is_dark_theme_pref(app: &AppHandle) -> bool {
    db_read_json::<serde_json::Value>(app, "app_settings")
        .and_then(|v| v.get("widgetTheme").and_then(|s| s.as_str()).map(|s| s == "dark"))
        .unwrap_or(false)
}

struct WebviewDataDir(PathBuf);
struct AppDataDir(PathBuf);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WidgetMode {
    Desktop,
    TopbarCollapsed,
    TopbarExpanded,
    PearuiHidden,
    PearuiExpanded,
}

impl WidgetMode {
    fn as_str(self) -> &'static str {
        match self {
            WidgetMode::Desktop => "desktop",
            WidgetMode::TopbarCollapsed => "topbar_collapsed",
            WidgetMode::TopbarExpanded => "topbar_expanded",
            WidgetMode::PearuiHidden => "pearui_hidden",
            WidgetMode::PearuiExpanded => "pearui_expanded",
        }
    }
}

struct WidgetRuntimeState {
    mode: WidgetMode,
    pinned_in_desktop: bool,
    last_expand_at: Option<Instant>,
    /// 顶栏胶囊当前物理位置，用于展开下拉和收起回原位
    topbar_anchor: Option<(i32, i32)>,
}

struct WidgetState(Mutex<WidgetRuntimeState>);

fn ensure_writable_dir(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".metor_write_probe");
    if std::fs::write(&probe, b"ok").is_err() {
        return false;
    }
    let _ = std::fs::remove_file(&probe);
    true
}

/// 按优先级自动选择真正可写的数据目录，避免 Windows AppData 权限或安全软件拦截导致 os error 5
fn resolve_writable_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(local_dir) = app.path().app_local_data_dir() {
        candidates.push(local_dir);
    }
    if let Ok(roaming_dir) = app.path().app_data_dir() {
        candidates.push(roaming_dir);
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("metor-data"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(".metor-data"));
    }
    candidates.push(std::env::temp_dir().join("metor-data"));

    for dir in &candidates {
        if ensure_writable_dir(dir) {
            return Ok(dir.clone());
        }
    }

    let tried = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    Err(format!("未能找到可写的数据目录，已尝试: {tried}"))
}

fn db_read_json<T: serde::de::DeserializeOwned>(app: &AppHandle, key: &str) -> Option<T> {
    let state = app.state::<DbState>();
    let conn = state.0.lock().ok()?;
    let raw: String = conn
        .query_row(
            "SELECT value_json FROM settings WHERE key = ?1",
            rusqlite::params![key],
            |row| row.get(0),
        )
        .ok()?;
    serde_json::from_str(&raw).ok()
}

fn db_write_json<T: serde::Serialize>(app: &AppHandle, key: &str, value: &T) {
    let Ok(json) = serde_json::to_string(value) else {
        return;
    };
    if let Ok(conn) = app.state::<DbState>().0.lock() {
        let now = chrono::Utc::now().to_rfc3339();
        let _ = conn.execute(
            "INSERT INTO settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at",
            rusqlite::params![key, json, now],
        );
    }
}

fn default_topbar_anchor(widget: &WebviewWindow) -> (i32, i32) {
    if let Ok(Some(monitor)) = widget
        .current_monitor()
        .or_else(|_| widget.primary_monitor())
    {
        let m_pos = monitor.position();
        let m_size = monitor.size();
        let scale = monitor.scale_factor();
        // 默认贴在 PearUI 顶部菜单栏正下方偏右位置，避免被 PearUI 置顶顶栏遮挡
        let right_offset = (280.0 * scale).round() as i32;
        let top_offset = (34.0 * scale).round() as i32;
        let x = (m_pos.x + m_size.width as i32 - right_offset).max(m_pos.x + 120);
        let y = m_pos.y + top_offset;
        return (x, y);
    }
    (900, 34)
}

fn default_desktop_pos(widget: &WebviewWindow) -> (i32, i32) {
    if let Ok(Some(monitor)) = widget
        .current_monitor()
        .or_else(|_| widget.primary_monitor())
    {
        let m_pos = monitor.position();
        let m_size = monitor.size();
        let scale = monitor.scale_factor();
        let phys_w = (WIDGET_EXPANDED_W * scale).round() as i32;
        let margin_right = (20.0 * scale).round() as i32;
        let margin_top = (52.0 * scale).round() as i32;
        let x = (m_pos.x + m_size.width as i32 - phys_w - margin_right).max(m_pos.x + 8);
        let y = m_pos.y + margin_top;
        return (x, y);
    }
    (800, 60)
}

fn apply_widget_mode(app: &AppHandle, target_mode: WidgetMode) -> Result<(), String> {
    let Some(widget) = app.get_webview_window("widget") else {
        return Ok(());
    };
    let scale = widget.scale_factor().unwrap_or(1.0);

    let (pinned_desktop, existing_anchor) = {
        let widget_state = app.state::<WidgetState>();
        let mut st = widget_state
            .0
            .lock()
            .map_err(|_| "状态锁异常".to_string())?;
        // 如果当前正处于顶栏胶囊态，先记下用户可能刚刚微调过的顶栏锚点
        if st.mode == WidgetMode::TopbarCollapsed {
            if let Ok(pos) = widget.outer_position() {
                st.topbar_anchor = Some((pos.x, pos.y));
            }
        }
        st.mode = target_mode;
        if target_mode == WidgetMode::TopbarExpanded || target_mode == WidgetMode::PearuiExpanded {
            st.last_expand_at = Some(Instant::now());
        }
        (st.pinned_in_desktop, st.topbar_anchor)
    };

    let dark = is_dark_theme_pref(app);
    match target_mode {
        WidgetMode::Desktop => {
            apply_windows_backdrop(&widget, true, dark);
            widget
                .set_size(Size::Logical(LogicalSize::new(
                    WIDGET_EXPANDED_W,
                    WIDGET_EXPANDED_H,
                )))
                .map_err(|e| format!("调整桌面卡片尺寸失败: {e}"))?;
            let (dx, dy) = db_read_json::<(i32, i32)>(app, "widget_position")
                .unwrap_or_else(|| default_desktop_pos(&widget));
            let _ = widget.set_position(PhysicalPosition::new(dx, dy));
            let _ = widget.set_always_on_top(pinned_desktop);
            let _ = widget.show();
            db_write_json(app, "widget_pref_mode", &"desktop");
        }
        WidgetMode::PearuiHidden => {
            let _ = widget.hide();
            db_write_json(app, "widget_pref_mode", &"pearui");
        }
        WidgetMode::PearuiExpanded => {
            apply_windows_backdrop(&widget, true, dark);
            // 只采样一次光标物理坐标，避免 x 与显示器匹配不一致
            let cursor_pos = commands::pearui::get_cursor_physical_pos();
            let target_monitor = cursor_pos
                .and_then(|(cx, cy)| {
                    widget.available_monitors().ok().and_then(|list| {
                        list.into_iter().find(|m| {
                            let pos = m.position();
                            let sz = m.size();
                            cx >= pos.x
                                && cx < pos.x + sz.width as i32
                                && cy >= pos.y
                                && cy < pos.y + sz.height as i32
                        })
                    })
                })
                .or_else(|| widget.current_monitor().ok().flatten())
                .or_else(|| widget.primary_monitor().ok().flatten());

            let active_scale = target_monitor
                .as_ref()
                .map(|m| m.scale_factor())
                .unwrap_or(scale);
            let panel_phys_w = (WIDGET_EXPANDED_W * active_scale).round() as i32;
            let topbar_bottom_offset = (34.0 * active_scale).round() as i32;

            // 优先定位在用户刚刚点击 PearUI 状态项的光标正下方；取不到则落回默认顶栏锚点
            let mut target_x = match cursor_pos {
                Some((cx, _)) => cx - panel_phys_w / 2,
                None => {
                    let fallback = existing_anchor
                        .or_else(|| db_read_json::<(i32, i32)>(app, "topbar_position"))
                        .unwrap_or_else(|| default_topbar_anchor(&widget));
                    fallback.0 - panel_phys_w / 2
                }
            };
            let mut target_y = topbar_bottom_offset;

            if let Some(monitor) = target_monitor {
                let m_pos = monitor.position();
                let m_size = monitor.size();
                let min_x = m_pos.x + 8;
                let max_x = m_pos.x + m_size.width as i32 - panel_phys_w - 8;
                target_x = target_x.clamp(min_x, max_x.max(min_x));
                target_y = m_pos.y + topbar_bottom_offset;
            }

            let _ = widget.set_position(PhysicalPosition::new(target_x, target_y));
            widget
                .set_size(Size::Logical(LogicalSize::new(
                    WIDGET_EXPANDED_W,
                    WIDGET_EXPANDED_H,
                )))
                .map_err(|e| format!("展开 PearUI 下拉面板失败: {e}"))?;
            let _ = widget.set_always_on_top(true);
            let _ = widget.show();
            let _ = widget.set_focus();
        }
        WidgetMode::TopbarCollapsed => {
            apply_windows_backdrop(&widget, false, dark);
            let mut anchor = existing_anchor
                .or_else(|| db_read_json::<(i32, i32)>(app, "topbar_position"))
                .unwrap_or_else(|| default_topbar_anchor(&widget));

            // 防止旧配置中 y 过小导致被 PearUI 置顶顶栏盖住看不到
            let min_visible_y = (28.0 * scale).round() as i32;
            if anchor.1 < min_visible_y {
                anchor.1 = (34.0 * scale).round() as i32;
            }

            {
                if let Ok(mut st) = app.state::<WidgetState>().0.lock() {
                    st.topbar_anchor = Some(anchor);
                }
            }

            widget
                .set_size(Size::Logical(LogicalSize::new(
                    TOPBAR_PILL_W,
                    TOPBAR_PILL_H,
                )))
                .map_err(|e| format!("调整顶栏胶囊尺寸失败: {e}"))?;
            let _ = widget.set_position(PhysicalPosition::new(anchor.0, anchor.1));
            let _ = widget.set_always_on_top(true);
            let _ = widget.show();
            db_write_json(app, "widget_pref_mode", &"topbar");
        }
        WidgetMode::TopbarExpanded => {
            apply_windows_backdrop(&widget, true, dark);
            let anchor = existing_anchor
                .or_else(|| db_read_json::<(i32, i32)>(app, "topbar_position"))
                .unwrap_or_else(|| default_topbar_anchor(&widget));

            {
                if let Ok(mut st) = app.state::<WidgetState>().0.lock() {
                    st.topbar_anchor = Some(anchor);
                }
            }

            let pill_phys_w = (TOPBAR_PILL_W * scale).round() as i32;
            let panel_phys_w = (WIDGET_EXPANDED_W * scale).round() as i32;
            let panel_phys_h = (WIDGET_EXPANDED_H * scale).round() as i32;
            let gap_y = (36.0 * scale).round() as i32;

            // 以顶栏胶囊水平中心为基准向正下方展开，并确保不超出屏幕左右边界
            let mut target_x = anchor.0 + (pill_phys_w - panel_phys_w) / 2;
            let mut target_y = anchor.1 + gap_y;

            if let Ok(Some(monitor)) = widget
                .current_monitor()
                .or_else(|_| widget.primary_monitor())
            {
                let m_pos = monitor.position();
                let m_size = monitor.size();
                let min_x = m_pos.x + 8;
                let max_x = m_pos.x + m_size.width as i32 - panel_phys_w - 8;
                let max_y = m_pos.y + m_size.height as i32 - panel_phys_h - 8;
                target_x = target_x.clamp(min_x, max_x.max(min_x));
                target_y = target_y.clamp(m_pos.y + 32, max_y.max(m_pos.y + 32));
            }

            widget
                .set_size(Size::Logical(LogicalSize::new(
                    WIDGET_EXPANDED_W,
                    WIDGET_EXPANDED_H,
                )))
                .map_err(|e| format!("展开顶栏面板失败: {e}"))?;
            let _ = widget.set_position(PhysicalPosition::new(target_x, target_y));
            let _ = widget.set_always_on_top(true);
            let _ = widget.show();
            let _ = widget.set_focus();
        }
    }

    let _ = app.emit("metor://mode-changed", target_mode.as_str());
    Ok(())
}

fn show_or_toggle_widget(app: &AppHandle, force_show: bool) {
    let cur_mode = app
        .state::<WidgetState>()
        .0
        .lock()
        .map(|s| s.mode)
        .unwrap_or(WidgetMode::Desktop);

    if cur_mode == WidgetMode::PearuiHidden {
        let _ = apply_widget_mode(app, WidgetMode::PearuiExpanded);
        return;
    }
    if cur_mode == WidgetMode::PearuiExpanded && !force_show {
        let _ = apply_widget_mode(app, WidgetMode::PearuiHidden);
        return;
    }
    if cur_mode == WidgetMode::TopbarCollapsed {
        let _ = apply_widget_mode(app, WidgetMode::TopbarExpanded);
        return;
    }
    if cur_mode == WidgetMode::TopbarExpanded && !force_show {
        let _ = apply_widget_mode(app, WidgetMode::TopbarCollapsed);
        return;
    }

    if let Some(widget) = app.get_webview_window("widget") {
        let visible = widget.is_visible().unwrap_or(false);
        if visible && !force_show {
            let _ = widget.hide();
        } else {
            let _ = widget.unminimize();
            let _ = widget.show();
            let _ = widget.set_focus();
        }
    }
}

fn get_or_create_manager(
    app: &AppHandle,
    initial_tab: Option<&str>,
) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("manager") {
        return Ok(existing);
    }

    let webview_dir = app.state::<WebviewDataDir>().0.clone();
    let url_str = match initial_tab {
        Some(t) if !t.is_empty() => format!("index.html?view=manager&tab={t}"),
        _ => "index.html?view=manager".to_string(),
    };
    let builder = WebviewWindowBuilder::new(app, "manager", WebviewUrl::App(url_str.into()))
    .title("Metor - 管理与设置")
    .inner_size(980.0, 680.0)
    .min_inner_size(800.0, 540.0)
    .resizable(true)
    .center()
    .visible(false)
    .data_directory(webview_dir);

    let win = builder
        .build()
        .map_err(|e| format!("创建管理窗口失败: {e}"))?;
    let win_clone = win.clone();
    let app_clone = app.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
            let _ = app_clone.emit("metor://data-changed", ());
        }
    });
    Ok(win)
}

/// 必须使用 async fn：Windows WebView2 在同步命令（主线程）里创建新窗口会导致死锁
#[tauri::command]
async fn open_manager_window(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let win = get_or_create_manager(&app, tab.as_deref())?;
    let _ = win.unminimize();
    win.show().map_err(|e| format!("显示管理窗口失败: {e}"))?;
    let _ = win.set_focus();
    if let Some(t) = tab {
        let _ = app.emit("metor://switch-tab", t);
    }
    Ok(())
}

#[tauri::command]
fn set_widget_mode(app: AppHandle, mode: String) -> Result<(), String> {
    let parsed = match mode.as_str() {
        "desktop" => WidgetMode::Desktop,
        "topbar_collapsed" => WidgetMode::TopbarCollapsed,
        "topbar_expanded" => WidgetMode::TopbarExpanded,
        "pearui_hidden" => WidgetMode::PearuiHidden,
        "pearui_expanded" => WidgetMode::PearuiExpanded,
        other => return Err(format!("不支持的悬浮窗模式: {other}")),
    };
    apply_widget_mode(&app, parsed)
}

#[tauri::command]
fn get_widget_mode(app: AppHandle) -> String {
    app.state::<WidgetState>()
        .0
        .lock()
        .map(|s| s.mode.as_str().to_string())
        .unwrap_or_else(|_| "desktop".to_string())
}

#[tauri::command]
fn set_widget_backdrop_theme(app: AppHandle, dark: bool) {
    let cur_mode = app
        .state::<WidgetState>()
        .0
        .lock()
        .map(|s| s.mode)
        .unwrap_or(WidgetMode::Desktop);
    if let Some(widget) = app.get_webview_window("widget") {
        let enable_acrylic = cur_mode != WidgetMode::TopbarCollapsed;
        apply_windows_backdrop(&widget, enable_acrylic, dark);
    }
}

#[tauri::command]
fn set_widget_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    if let Ok(mut st) = app.state::<WidgetState>().0.lock() {
        st.pinned_in_desktop = pinned;
    }
    if let Some(widget) = app.get_webview_window("widget") {
        widget
            .set_always_on_top(pinned)
            .map_err(|e| format!("切换置顶状态失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn hide_widget_window(app: AppHandle) {
    if let Some(widget) = app.get_webview_window("widget") {
        let _ = widget.hide();
    }
}

#[tauri::command]
fn notify_data_changed(app: AppHandle) {
    let _ = app.emit("metor://data-changed", ());
}

#[tauri::command]
fn set_tray_tooltip(app: AppHandle, tooltip: String) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Err(e) = tray.set_tooltip(Some(tooltip)) {
            eprintln!("[Metor] 跳过托盘提示更新（系统托盘不可写）: {e}");
        }
    }
    Ok(())
}

fn cleanup_before_exit(app: &AppHandle) {
    commands::pearui::clear_pearui_widget_file();
    if let Some(dir) = app.try_state::<AppDataDir>() {
        commands::pearui::cleanup_ipc_file(&dir.0);
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    cleanup_before_exit(&app);
    app.exit(0);
}

fn handle_ipc_action(app: &AppHandle, action: &str) {
    match action {
        "toggle" => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                show_or_toggle_widget(&handle, false);
            });
        }
        "open" => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(win) = get_or_create_manager(&handle, Some("overview")) {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            });
        }
        "refresh" => {
            let _ = app.emit("metor://request-refresh", ());
        }
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 启动最早期检查：若是 metor:// 唤醒或重复启动且已有主实例运行，则直接转发动作并秒退
    let startup_uri_action = commands::pearui::parse_uri_action_from_args();
    let forward_action = startup_uri_action.as_deref().unwrap_or("toggle");
    if commands::pearui::try_forward_to_running_instance(forward_action) {
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            let data_dir = resolve_writable_data_dir(app.handle())?;
            let webview_dir = data_dir.join("webview");
            let _ = std::fs::create_dir_all(&webview_dir);
            eprintln!("[Metor] 使用数据目录: {}", data_dir.display());
            app.manage(WebviewDataDir(webview_dir.clone()));
            app.manage(AppDataDir(data_dir.clone()));

            let db_path = data_dir.join("metor.db");
            let conn = init_database(&db_path)?;
            app.manage(DbState(Mutex::new(conn)));

            // 读取上次偏好模式与 PearUI 融合开关
            let pref_mode = db_read_json::<String>(app.handle(), "widget_pref_mode")
                .unwrap_or_else(|| "topbar".to_string());
            let pearui_enabled = db_read_json::<serde_json::Value>(app.handle(), "app_settings")
                .and_then(|v| v.get("pearuiEnabled").and_then(|b| b.as_bool()))
                .unwrap_or(false);
            if pearui_enabled {
                tauri::async_runtime::spawn_blocking(
                    commands::pearui::ensure_protocol_registered_silent,
                );
            }

            let initial_mode = if pref_mode == "desktop" {
                WidgetMode::Desktop
            } else if pearui_enabled || pref_mode == "pearui" {
                WidgetMode::PearuiHidden
            } else {
                WidgetMode::TopbarCollapsed
            };

            app.manage(WidgetState(Mutex::new(WidgetRuntimeState {
                mode: initial_mode,
                pinned_in_desktop: false,
                last_expand_at: None,
                topbar_anchor: db_read_json::<(i32, i32)>(app.handle(), "topbar_position"),
            })));

            // 启动单实例本地 IPC 监听（响应 PearUI 点击发出的 metor://toggle / open / refresh）
            let ipc_handle = app.handle().clone();
            if let Err(e) = commands::pearui::start_ipc_server(&data_dir, move |action| {
                handle_ipc_action(&ipc_handle, &action);
            }) {
                eprintln!("[Metor] 单实例 IPC 监听启动受限（不影响基础功能）: {e}");
            }

            let widget = WebviewWindowBuilder::new(
                app,
                "widget",
                WebviewUrl::App("index.html?view=widget".into()),
            )
            .title("Metor Widget")
            .inner_size(WIDGET_EXPANDED_W, WIDGET_EXPANDED_H)
            .min_inner_size(80.0, 24.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .always_on_top(false)
            .visible(false)
            .data_directory(webview_dir)
            .build()?;

            let _ = apply_widget_mode(app.handle(), initial_mode);
            if let Some(ref action) = startup_uri_action {
                let handle_init = app.handle().clone();
                let act = action.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    handle_ipc_action(&handle_init, &act);
                });
            }

            // 监听关闭、拖动位置记忆、以及顶栏下拉态失焦自动收起
            let widget_clone = widget.clone();
            let app_handle = app.handle().clone();
            let last_save: Mutex<Option<Instant>> = Mutex::new(None);

            widget.on_window_event(move |event| match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = widget_clone.hide();
                }
                WindowEvent::Focused(false) => {
                    let collapse_target = app_handle
                        .state::<WidgetState>()
                        .0
                        .lock()
                        .ok()
                        .and_then(|st| {
                            let elapsed_ok = st
                                .last_expand_at
                                .map(|t| t.elapsed() >= Duration::from_millis(220))
                                .unwrap_or(true);
                            if !elapsed_ok {
                                return None;
                            }
                            match st.mode {
                                WidgetMode::TopbarExpanded => Some(WidgetMode::TopbarCollapsed),
                                WidgetMode::PearuiExpanded => Some(WidgetMode::PearuiHidden),
                                _ => None,
                            }
                        });
                    if let Some(target) = collapse_target {
                        // 在下一帧异步收起，避免在 Windows WM_KILLFOCUS 同步钩子中直接 set_size/hide 失效
                        let handle_async = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(20)).await;
                            let still_expanded = handle_async
                                .state::<WidgetState>()
                                .0
                                .lock()
                                .map(|st| {
                                    matches!(
                                        st.mode,
                                        WidgetMode::TopbarExpanded | WidgetMode::PearuiExpanded
                                    )
                                })
                                .unwrap_or(false);
                            if still_expanded {
                                let _ = apply_widget_mode(&handle_async, target);
                            }
                        });
                    }
                }
                WindowEvent::Moved(pos) => {
                    let cur_mode = app_handle
                        .state::<WidgetState>()
                        .0
                        .lock()
                        .map(|st| st.mode)
                        .unwrap_or(WidgetMode::Desktop);

                    // PearUI 原生下拉态由点击光标自动定位，不覆盖胶囊锚点或桌面坐标
                    if matches!(cur_mode, WidgetMode::PearuiExpanded | WidgetMode::PearuiHidden) {
                        return;
                    }

                    // 顶栏展开态拖动时，同步更新顶栏胶囊的水平锚点，收起后自动对齐新位置
                    if cur_mode == WidgetMode::TopbarExpanded {
                        let scale = widget_clone.scale_factor().unwrap_or(1.0);
                        let pill_phys_w = (TOPBAR_PILL_W * scale).round() as i32;
                        let panel_phys_w = (WIDGET_EXPANDED_W * scale).round() as i32;
                        let new_anchor_x = (pos.x + (panel_phys_w - pill_phys_w) / 2).max(8);
                        let top_y = (34.0 * scale).round() as i32;
                        if let Ok(mut st) = app_handle.state::<WidgetState>().0.lock() {
                            let y = st.topbar_anchor.map(|a| a.1).unwrap_or(top_y);
                            st.topbar_anchor = Some((new_anchor_x, y));
                        }
                        if let Ok(mut guard) = last_save.lock() {
                            let should_save = guard
                                .map(|t| t.elapsed() >= Duration::from_millis(350))
                                .unwrap_or(true);
                            if should_save {
                                *guard = Some(Instant::now());
                                let saved = app_handle
                                    .state::<WidgetState>()
                                    .0
                                    .lock()
                                    .ok()
                                    .and_then(|st| st.topbar_anchor)
                                    .unwrap_or((new_anchor_x, top_y));
                                db_write_json(&app_handle, "topbar_position", &saved);
                            }
                        }
                        return;
                    }

                    if cur_mode == WidgetMode::TopbarCollapsed {
                        if let Ok(mut st) = app_handle.state::<WidgetState>().0.lock() {
                            st.topbar_anchor = Some((pos.x, pos.y));
                        }
                    }

                    if let Ok(mut guard) = last_save.lock() {
                        let should_save = guard
                            .map(|t| t.elapsed() >= Duration::from_millis(350))
                            .unwrap_or(true);
                        if should_save {
                            *guard = Some(Instant::now());
                            let key = if cur_mode == WidgetMode::TopbarCollapsed {
                                "topbar_position"
                            } else {
                                "widget_position"
                            };
                            db_write_json(&app_handle, key, &(pos.x, pos.y));
                        }
                    }
                }
                _ => {}
            });

            let toggle_widget_item = MenuItem::with_id(
                app,
                "toggle_widget",
                "展开 / 收起 Metor",
                true,
                None::<&str>,
            )?;
            let switch_desktop = MenuItem::with_id(
                app,
                "switch_desktop",
                "切换为桌面小组件模式",
                true,
                None::<&str>,
            )?;
            let switch_topbar = MenuItem::with_id(
                app,
                "switch_topbar",
                "切换为顶栏下拉模式",
                true,
                None::<&str>,
            )?;
            let open_manager =
                MenuItem::with_id(app, "open_manager", "打开管理与设置", true, None::<&str>)?;
            let refresh_all =
                MenuItem::with_id(app, "refresh_all", "立即刷新全部额度", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Metor", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &toggle_widget_item,
                    &switch_topbar,
                    &switch_desktop,
                    &open_manager,
                    &refresh_all,
                    &quit,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .menu(&menu)
                .tooltip("Metor - AI 额度仪表盘")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle_widget" => show_or_toggle_widget(app, false),
                    "switch_desktop" => {
                        let _ = apply_widget_mode(app, WidgetMode::Desktop);
                    }
                    "switch_topbar" => {
                        let _ = apply_widget_mode(app, WidgetMode::TopbarCollapsed);
                    }
                    "open_manager" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Ok(win) = get_or_create_manager(&handle, Some("overview")) {
                                let _ = win.unminimize();
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        });
                    }
                    "refresh_all" => {
                        let _ = app.emit("metor://request-refresh", ());
                    }
                    "quit" => {
                        cleanup_before_exit(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_or_toggle_widget(tray.app_handle(), false);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            if let Err(e) = tray_builder.build(app) {
                eprintln!("[Metor] 创建系统托盘受限（不影响悬浮小组件运行）: {e}");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_manager_window,
            set_widget_mode,
            get_widget_mode,
            set_widget_backdrop_theme,
            set_widget_pinned,
            hide_widget_window,
            notify_data_changed,
            set_tray_tooltip,
            quit_app,
            commands::autostart::autostart_is_enabled,
            commands::autostart::autostart_set_enabled,
            commands::secrets::secret_set,
            commands::secrets::secret_get,
            commands::secrets::secret_exists,
            commands::secrets::secret_delete,
            commands::storage::db_list_accounts,
            commands::storage::db_upsert_account,
            commands::storage::db_delete_account,
            commands::storage::db_insert_snapshot,
            commands::storage::db_list_latest_snapshots,
            commands::storage::db_list_account_history,
            commands::storage::db_get_setting,
            commands::storage::db_set_setting,
            commands::http::http_request,
            commands::probe::probe_local_environment,
            commands::probe::read_env_var_value,
            commands::probe::import_detected_secret,
            commands::probe::scan_claude_code_usage,
            commands::probe::scan_gemini_cli_usage,
            commands::probe::scan_antigravity_usage,
            commands::probe::scan_codex_cli_usage,
            commands::probe::scan_qwen_cli_usage,
            commands::bailian::fetch_bailian_token_plan,
            commands::pearui::pearui_get_status,
            commands::pearui::pearui_sync_widget,
            commands::pearui::pearui_clear_widget,
            commands::pearui::pearui_register_protocol,
            commands::pearui::pearui_disable_legacy_bridge,
            commands::pearui::open_bailian_relogin_terminal,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Metor 应用失败")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                cleanup_before_exit(app_handle);
            }
        });
}
