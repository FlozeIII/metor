import { bridge } from "../services/bridge";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const qwenCliProvider: ProviderAdapter = {
  meta: {
    id: "qwen_cli",
    name: "Qwen Code（本机订阅用量）",
    shortName: "Qwen Code",
    category: "subscription_tool",
    accentColor: "#6366f1",
    description:
      "无需 API Key。异步只读扫描本机 ~/.qwen/usage/token-usage-*.jsonl，统计近 5 小时、今日、近 7 天与本月累计 Token 用量（千问 Token Plan 订阅适用）。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空默认读取 ~/.qwen/usage",
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await bridge.scanQwenCliUsage(ctx.config.customDir);
    if (!report.found) {
      throw new Error(report.note);
    }

    const dailySeries = report.daily.map((d) => ({
      date: d.date,
      requests: d.requests,
      tokens: d.inputTokens + d.outputTokens + d.cacheReadTokens,
      costUsd: 0,
    }));

    // 千问 Token Plan 无公开可查的官方上限，绝不伪造；仅在用户显式填写参考上限时计算百分比
    const monthlyLimit = ctx.config.monthlyTokenLimit;
    const limitValue =
      typeof monthlyLimit === "number" &&
      Number.isFinite(monthlyLimit) &&
      monthlyLimit > 0
        ? monthlyLimit
        : null;
    const usagePercent =
      limitValue !== null
        ? Math.min(100, (report.monthTokens / limitValue) * 100)
        : null;

    const statsDisabled =
      report.usageStatisticsEnabled === false &&
      report.monthRequests === 0 &&
      report.weekRequests === 0;
    const modelTag = report.defaultModel
      ? ` · 模型 ${report.defaultModel}`
      : "";
    const recent5hPart =
      report.window5hTokens > 0
        ? ` · 近 5h ${formatTokens(report.window5hTokens)}`
        : "";

    return {
      kind: "quota",
      sourceMode: "local_log",
      periodLabel:
        limitValue !== null ? "本月累计（参考上限）" : "本月累计（本机日志）",
      usedValue: report.monthTokens,
      limitValue,
      unit: "tokens",
      usagePercent,
      // 主指标为本月累计，不把 5h 滚动窗口时间作为重置倒计时，避免误导用户
      resetAt: null,
      todaySummary: `今日 ${report.todayRequests} 次 · ${formatTokens(
        report.todayTokens
      )} tokens`,
      weekSummary: `近 7 天 ${report.weekRequests} 次 · ${formatTokens(
        report.weekTokens
      )} tokens`,
      dailySeries,
      summaryText: statsDisabled
        ? "本月 0 tokens（已关闭用量统计）"
        : `本月 ${formatTokens(report.monthTokens)} tokens`,
      detailText: statsDisabled
        ? "已关闭用量统计，请在 Qwen Code 设置中开启后重新扫描"
        : `今日 ${formatTokens(report.todayTokens)}${recent5hPart} · 近 7 天 ${formatTokens(
            report.weekTokens
          )}${modelTag}`,
    };
  },
};
