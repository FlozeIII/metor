export type CurrencyCode = "CNY" | "USD" | "EUR" | "JPY";

export type ProviderId =
  | "deepseek"
  | "siliconflow"
  | "moonshot"
  | "openrouter"
  | "openai"
  | "new_api"
  | "custom_http"
  | "claude_code"
  | "antigravity"
  | "codex_cli"
  | "qwen_cli"
  | "qwen_token_plan"
  | "gemini_cli"
  | "gemini_api";

export type ProviderCategory = "api_balance" | "subscription_tool";

export interface AccountRecord {
  id: string;
  name: string;
  providerId: ProviderId;
  enabled: boolean;
  configJson: string;
  secretRef: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccountConfig {
  baseUrl?: string;
  userId?: string;
  customDir?: string;
  /** 资金余额型低余额告警阈值（按账号原币种计算） */
  lowBalanceThreshold?: number;
  /** 周期配额型高使用率告警阈值（0~100，如 85 表示超过 85% 提醒） */
  highUsagePercentThreshold?: number;
  /** Claude Code 5 小时窗口参考预算（USD），用于计算可视化进度条 */
  windowBudgetUsd?: number;
  /** Gemini CLI 自定义每日请求上限 */
  dailyRequestLimit?: number;
  /** Qwen Code 可选本月参考 Token 上限（单位：Tokens，留空不计算百分比） */
  monthlyTokenLimit?: number;
  /** 自定义 HTTP/JSON 适配器字段 */
  customJsonPath?: string;
  customCurrency?: CurrencyCode;
  customAuthHeader?: string;
  customAuthPrefix?: string;
  /** 附注，例如个人号/公司号 */
  note?: string;
}

export interface BalanceBreakdown {
  currency: string;
  totalBalance: number;
  toppedUpBalance?: number;
  grantedBalance?: number;
  usedTotal?: number;
}

export interface DailyMetricPoint {
  date: string;
  requests: number;
  tokens: number;
  costUsd: number;
}

export interface BalancePayload {
  kind: "balance";
  primaryCurrency: string;
  totalBalance: number;
  toppedUpBalance?: number;
  grantedBalance?: number;
  usedTotal?: number;
  isAvailable: boolean;
  currencies: BalanceBreakdown[];
  summaryText: string;
  detailText?: string;
}

export interface QuotaPayload {
  kind: "quota";
  /** 精确接口 | 本机日志估算 | 状态检测 */
  sourceMode: "api" | "local_log" | "health_check";
  periodLabel: string;
  usedValue: number;
  limitValue: number | null;
  unit: string;
  usagePercent: number | null;
  resetAt?: string | null;
  todaySummary?: string;
  weekSummary?: string;
  estimatedCostUsd?: number;
  dailySeries?: DailyMetricPoint[];
  summaryText: string;
  detailText?: string;
}

export type SnapshotPayload = BalancePayload | QuotaPayload;

export interface SnapshotRecord {
  id: number;
  accountId: string;
  fetchedAt: string;
  status: "ok" | "error";
  kind: "balance" | "quota";
  payloadJson: string;
  errorMessage: string | null;
}

export interface ParsedSnapshot {
  record: SnapshotRecord;
  payload: SnapshotPayload | null;
}

export type PearuiDisplayStyle =
  | "balance_only"
  | "balance_and_quota"
  | "pinned_account";

export interface AppSettings {
  displayCurrency: CurrencyCode;
  pollIntervalMinutes: number;
  proxyUrl: string;
  enableDesktopAlerts: boolean;
  webhookUrl: string;
  webhookType: "generic" | "feishu" | "dingtalk" | "discord";
  widgetTheme: "light" | "dark";
  /** 是否开启 PearUI 顶部菜单栏原生融合模式 */
  pearuiEnabled: boolean;
  /** PearUI 菜单栏显示样式 */
  pearuiDisplayStyle: PearuiDisplayStyle;
  /** 当样式为 pinned_account 时指定的账号 ID */
  pearuiPinnedAccountId: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  displayCurrency: "CNY",
  pollIntervalMinutes: 15,
  proxyUrl: "",
  enableDesktopAlerts: true,
  webhookUrl: "",
  webhookType: "generic",
  widgetTheme: "light",
  pearuiEnabled: false,
  pearuiDisplayStyle: "balance_and_quota",
  pearuiPinnedAccountId: "",
};

export interface PearuiStatus {
  pearuiDetected: boolean;
  widgetsDir: string;
  protocolRegistered: boolean;
  legacyBridgeDetected: boolean;
}

export interface PearuiWidgetPayload {
  text: string;
  tooltip: string;
  status: "ok" | "warn" | "error";
  onClickCommand: string;
}

export interface ExchangeRatesCache {
  base: "USD";
  rates: Record<string, number>;
  updatedAt: string;
  source: "live" | "fallback";
}

export interface DetectedEnvVar {
  envName: string;
  suggestedProvider: ProviderId;
  label: string;
  maskedPreview: string;
  baseUrl?: string | null;
  sourceNote: string;
  importSourceId: string;
}

export interface DetectedToolDir {
  toolId: string;
  suggestedProvider: ProviderId;
  label: string;
  path: string;
  detail: string;
}

export interface LocalProbeResult {
  envVars: DetectedEnvVar[];
  localTools: DetectedToolDir[];
}

export interface ClaudeCodeUsageReport {
  found: boolean;
  baseDir: string;
  scannedFiles: number;
  backendProvider: "anthropic" | "deepseek" | "custom_api" | string;
  backendModel: string | null;
  window5hRequests: number;
  window5hTokens: number;
  window5hCostUsd: number;
  window5hResetAt: string | null;
  todayRequests: number;
  todayTokens: number;
  todayCostUsd: number;
  weekRequests: number;
  weekTokens: number;
  weekCostUsd: number;
  daily: Array<{
    date: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    estimatedCostUsd: number;
  }>;
  note: string;
}

export interface GeminiCliUsageReport {
  found: boolean;
  baseDir: string;
  authType: string;
  defaultModel: string | null;
  oauthLoggedIn: boolean;
  oauthExpiryAt: string | null;
  todayRequests: number;
  todayTokens: number;
  weekRequests: number;
  weekTokens: number;
  dailyLimitHint: number;
  scannedSessions: number;
  note: string;
}

export interface AntigravityUsageReport {
  found: boolean;
  baseDir: string;
  scannedSessions: number;
  window5hRequests: number;
  window5hTokens: number;
  window5hResetAt: string | null;
  todayRequests: number;
  todayTokens: number;
  weekRequests: number;
  weekTokens: number;
  daily: Array<{
    date: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    estimatedCostUsd: number;
  }>;
  note: string;
}

export type CodexCliUsageReport = AntigravityUsageReport;

export interface BailianTokenPlanReport {
  cliInstalled: boolean;
  cliPath: string | null;
  authenticated: boolean;
  planTier: string | null;
  per5hPercent: number | null;
  per5hResetAt: string | null;
  per1wPercent: number | null;
  per1wResetAt: string | null;
  per1mPercent: number | null;
  per1mResetAt: string | null;
  sourceCommand: string | null;
  note: string;
}

export interface QwenCliUsageReport {
  found: boolean;
  baseDir: string;
  scannedFiles: number;
  defaultModel: string | null;
  usageStatisticsEnabled: boolean | null;
  window5hRequests: number;
  window5hTokens: number;
  window5hResetAt: string | null;
  todayRequests: number;
  todayTokens: number;
  weekRequests: number;
  weekTokens: number;
  monthRequests: number;
  monthTokens: number;
  daily: Array<{
    date: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    estimatedCostUsd: number;
  }>;
  note: string;
}
