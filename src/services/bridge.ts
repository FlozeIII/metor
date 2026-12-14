import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AccountRecord,
  AntigravityUsageReport,
  BailianTokenPlanReport,
  ClaudeCodeUsageReport,
  CodexCliUsageReport,
  GeminiCliUsageReport,
  LocalProbeResult,
  PearuiStatus,
  PearuiWidgetPayload,
  QwenCliUsageReport,
  SnapshotRecord,
} from "../types/quota";

export interface HttpRequestInput {
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  proxyUrl?: string;
}

export interface HttpResponseOutput {
  status: number;
  ok: boolean;
  body: string;
  headers: Record<string, string>;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export const bridge = {
  // 悬浮窗、管理窗与托盘控制
  async openManagerWindow(tab?: "overview" | "trends" | "settings"): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("open_manager_window", { tab: tab ?? null });
  },

  async setWidgetMode(
    mode:
      | "desktop"
      | "topbar_collapsed"
      | "topbar_expanded"
      | "pearui_hidden"
      | "pearui_expanded"
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("set_widget_mode", { mode });
  },

  async getWidgetMode(): Promise<
    | "desktop"
    | "topbar_collapsed"
    | "topbar_expanded"
    | "pearui_hidden"
    | "pearui_expanded"
  > {
    if (!isTauriRuntime()) return "desktop";
    return invoke("get_widget_mode");
  },

  async setWidgetPinned(pinned: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("set_widget_pinned", { pinned });
  },

  async setWidgetBackdropTheme(dark: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("set_widget_backdrop_theme", { dark });
  },

  async hideWidgetWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("hide_widget_window");
  },

  async notifyDataChanged(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("notify_data_changed");
  },

  async setTrayTooltip(tooltip: string): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke("set_tray_tooltip", { tooltip });
    } catch {
      // 忽略第三方桌面/任务栏接管托盘导致的提示更新失败
    }
  },

  async quitApp(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("quit_app");
  },

  async getAutostartEnabled(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("autostart_is_enabled");
  },

  async setAutostartEnabled(enabled: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("autostart_set_enabled", { enabled });
  },

  async onEvent(name: string, handler: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen(name, () => handler());
  },

  async onEventPayload<T>(
    name: string,
    handler: (payload: T) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<T>(name, (ev) => handler(ev.payload));
  },

  // Windows 原生凭据保险箱
  async secretSet(key: string, value: string): Promise<void> {
    await invoke("secret_set", { key, value });
  },

  async secretGet(key: string): Promise<string | null> {
    return invoke<string | null>("secret_get", { key });
  },

  async secretExists(key: string): Promise<boolean> {
    return invoke<boolean>("secret_exists", { key });
  },

  async secretDelete(key: string): Promise<void> {
    await invoke("secret_delete", { key });
  },

  // 本地 SQLite 数据库
  async listAccounts(): Promise<AccountRecord[]> {
    return invoke<AccountRecord[]>("db_list_accounts");
  },

  async upsertAccount(input: {
    id: string;
    name: string;
    providerId: string;
    enabled: boolean;
    configJson: string;
    secretRef: string | null;
    sortOrder: number;
  }): Promise<AccountRecord> {
    return invoke<AccountRecord>("db_upsert_account", { input });
  },

  async deleteAccount(id: string): Promise<void> {
    await invoke("db_delete_account", { id });
  },

  async insertSnapshot(input: {
    accountId: string;
    fetchedAt?: string;
    status: "ok" | "error";
    kind: "balance" | "quota";
    payloadJson: string;
    errorMessage?: string | null;
  }): Promise<SnapshotRecord> {
    return invoke<SnapshotRecord>("db_insert_snapshot", { input });
  },

  async listLatestSnapshots(): Promise<SnapshotRecord[]> {
    return invoke<SnapshotRecord[]>("db_list_latest_snapshots");
  },

  async listAccountHistory(
    accountId: string,
    limit = 120
  ): Promise<SnapshotRecord[]> {
    return invoke<SnapshotRecord[]>("db_list_account_history", {
      accountId,
      limit,
    });
  },

  async getSetting(key: string): Promise<string | null> {
    return invoke<string | null>("db_get_setting", { key });
  },

  async setSetting(key: string, valueJson: string): Promise<void> {
    await invoke("db_set_setting", { key, valueJson });
  },

  // 受控 HTTP 请求（支持 {{SECRET:key}} 自动注入与代理）
  async httpRequest(input: HttpRequestInput): Promise<HttpResponseOutput> {
    return invoke<HttpResponseOutput>("http_request", { input });
  },

  // 本机白名单只读探测与日志扫描
  async probeLocalEnvironment(): Promise<LocalProbeResult> {
    return invoke<LocalProbeResult>("probe_local_environment");
  },

  async readEnvVarValue(envName: string): Promise<string | null> {
    return invoke<string | null>("read_env_var_value", { envName });
  },

  async importDetectedSecret(
    importSourceId: string,
    secretRef: string
  ): Promise<boolean> {
    return invoke<boolean>("import_detected_secret", {
      importSourceId,
      secretRef,
    });
  },

  async scanClaudeCodeUsage(
    customDir?: string
  ): Promise<ClaudeCodeUsageReport> {
    return invoke<ClaudeCodeUsageReport>("scan_claude_code_usage", {
      customDir: customDir || null,
    });
  },

  async scanGeminiCliUsage(customDir?: string): Promise<GeminiCliUsageReport> {
    return invoke<GeminiCliUsageReport>("scan_gemini_cli_usage", {
      customDir: customDir || null,
    });
  },

  async scanAntigravityUsage(
    customDir?: string
  ): Promise<AntigravityUsageReport> {
    return invoke<AntigravityUsageReport>("scan_antigravity_usage", {
      customDir: customDir || null,
    });
  },

  async scanCodexCliUsage(customDir?: string): Promise<CodexCliUsageReport> {
    return invoke<CodexCliUsageReport>("scan_codex_cli_usage", {
      customDir: customDir || null,
    });
  },

  async scanQwenCliUsage(customDir?: string): Promise<QwenCliUsageReport> {
    return invoke<QwenCliUsageReport>("scan_qwen_cli_usage", {
      customDir: customDir || null,
    });
  },

  async fetchBailianTokenPlan(
    customCliPath?: string
  ): Promise<BailianTokenPlanReport> {
    return invoke<BailianTokenPlanReport>("fetch_bailian_token_plan", {
      customCliPath: customCliPath || null,
    });
  },

  // PearUI 顶栏原生融合、协议注册与快捷重登
  async pearuiGetStatus(): Promise<PearuiStatus> {
    if (!isTauriRuntime()) {
      return {
        pearuiDetected: false,
        widgetsDir: "",
        protocolRegistered: false,
        legacyBridgeDetected: false,
      };
    }
    return invoke<PearuiStatus>("pearui_get_status");
  },

  async pearuiSyncWidget(payload: PearuiWidgetPayload): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("pearui_sync_widget", { payload });
  },

  async pearuiClearWidget(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("pearui_clear_widget");
  },

  async pearuiRegisterProtocol(enabled: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("pearui_register_protocol", { enabled });
  },

  async pearuiDisableLegacyBridge(): Promise<string> {
    if (!isTauriRuntime()) return "仅在桌面端支持";
    return invoke<string>("pearui_disable_legacy_bridge");
  },

  async openBailianReloginTerminal(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("open_bailian_relogin_terminal");
  },
};
