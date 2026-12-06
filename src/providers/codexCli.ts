import { invoke } from "@tauri-apps/api/core";
import type { CodexCliUsageReport, QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const codexCliProvider: ProviderAdapter = {
  meta: {
    id: "codex_cli",
    name: "Codex CLI（本机日志）",
    shortName: "Codex CLI",
    category: "subscription_tool",
    accentColor: "#22c55e",
    description:
      "无需 API Key。异步只读扫描本机 ~/.codex/sessions 会话日志，统计近 5 小时、今日与近 7 天 Token 用量。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空默认读取 ~/.codex/sessions",
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await invoke<CodexCliUsageReport>("scan_codex_cli_usage", {
      customDir: ctx.config.customDir || null,
    });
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
      todaySummary: `今日 ${report.todayRequests} 次 · ${formatTokens(
        report.todayTokens
      )} tokens`,
      weekSummary: `近 7 天 ${report.weekRequests} 次 · ${formatTokens(
        report.weekTokens
      )} tokens`,
      dailySeries,
      summaryText: `今日 ${formatTokens(report.todayTokens)} tokens`,
      detailText: `近 5h ${report.window5hRequests} 次 (${formatTokens(
        report.window5hTokens
      )}) · 近 7 天 ${formatTokens(report.weekTokens)}`,
    };
  },
};
