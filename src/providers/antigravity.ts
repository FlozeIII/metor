import { invoke } from "@tauri-apps/api/core";
import type { AntigravityUsageReport, QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const antigravityProvider: ProviderAdapter = {
  meta: {
    id: "antigravity",
    name: "Antigravity（本地用量追踪）",
    shortName: "Antigravity",
    category: "subscription_tool",
    accentColor: "#6366f1",
    description:
      "无需 API Key。只读解析本机 ~/.gemini/antigravity/brain 公开会话日志，统计近 5 小时、今日与近 7 天调用次数和 Token 消耗（官方剩余配额暂未开放外部 API）。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空默认读取 ~/.gemini/antigravity/brain",
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await invoke<AntigravityUsageReport>(
      "scan_antigravity_usage",
      { customDir: ctx.config.customDir || null }
    );
    if (!report.found) {
      throw new Error(report.note);
    }

    const dailySeries = report.daily.map((d) => ({
      date: d.date,
      requests: d.requests,
      tokens: d.inputTokens + d.outputTokens + d.cacheReadTokens,
      costUsd: 0,
    }));

    return {
      kind: "quota",
      sourceMode: "local_log",
      periodLabel: "今日用量（本机日志）",
      usedValue: report.todayTokens,
      limitValue: null,
      unit: "tokens",
      usagePercent: null,
      resetAt: report.window5hResetAt,
      todaySummary: `今日 ${report.todayRequests} 轮 · ${formatTokens(
        report.todayTokens
      )} tokens`,
      weekSummary: `近 7 天 ${report.weekRequests} 轮 · ${formatTokens(
        report.weekTokens
      )} tokens`,
      dailySeries,
      summaryText: `今日 ${formatTokens(report.todayTokens)} tokens`,
      detailText: `近 5h ${report.window5hRequests} 轮 (${formatTokens(
        report.window5hTokens
      )}) · 今日 ${report.todayRequests} 轮 · 近 7 天 ${formatTokens(
        report.weekTokens
      )}`,
    };
  },
};
