import { bridge } from "../services/bridge";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const geminiCliProvider: ProviderAdapter = {
  meta: {
    id: "gemini_cli",
    name: "Gemini CLI（本机配额追踪）",
    shortName: "Gemini CLI",
    category: "subscription_tool",
    accentColor: "#3b82f6",
    description:
      "无需 API Key。只读读取本机 ~/.gemini 配置与会话日志，监控 OAuth 登录状态与今日请求次数 / 每日参考配额。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空默认读取 ~/.gemini",
    defaultHighUsagePercent: 85,
    defaultDailyRequestLimit: 1000,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await bridge.scanGeminiCliUsage(ctx.config.customDir);
    if (!report.found) {
      throw new Error(report.note);
    }

    const dailyLimit =
      typeof ctx.config.dailyRequestLimit === "number" &&
      ctx.config.dailyRequestLimit > 0
        ? ctx.config.dailyRequestLimit
        : report.dailyLimitHint;

    const percent = Math.min(100, (report.todayRequests / dailyLimit) * 100);
    // 计算次日凌晨重置时间（参考每日配额重置）
    const nextMidnight = new Date();
    nextMidnight.setHours(24, 0, 0, 0);

    const authDesc = report.oauthLoggedIn
      ? `OAuth 已登录（${report.authType}）`
      : `认证模式：${report.authType}`;

    return {
      kind: "quota",
      sourceMode: "local_log",
      periodLabel: "今日请求（本机日志）",
      usedValue: report.todayRequests,
      limitValue: dailyLimit,
      unit: "次",
      usagePercent: Number(percent.toFixed(1)),
      resetAt: nextMidnight.toISOString(),
      todaySummary: `今日 ${report.todayRequests} / ${dailyLimit} 次${
        report.todayTokens > 0 ? ` · ${formatTokens(report.todayTokens)} tokens` : ""
      }`,
      weekSummary: `近 7 天 ${report.weekRequests} 次请求`,
      summaryText: `${report.todayRequests} / ${dailyLimit} 次`,
      detailText: `${authDesc}${
        report.defaultModel ? ` · 模型 ${report.defaultModel}` : ""
      }`,
    };
  },
};
