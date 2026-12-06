import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const claudeCodeProvider: ProviderAdapter = {
  meta: {
    id: "claude_code",
    name: "Claude Code（本机日志）",
    shortName: "Claude Code",
    category: "subscription_tool",
    accentColor: "#f59e0b",
    description:
      "无需 API Key。只读扫描本机 ~/.claude/projects 日志，自动识别你用的是 DeepSeek API、自定义中转还是 Anthropic 订阅。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空默认读取 ~/.claude/projects",
    defaultHighUsagePercent: 85,
    defaultWindowBudgetUsd: 15,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await bridge.scanClaudeCodeUsage(ctx.config.customDir);
    if (!report.found) {
      throw new Error(report.note);
    }

    const dailySeries = report.daily.map((d) => ({
      date: d.date,
      requests: d.requests,
      tokens:
        d.inputTokens + d.outputTokens + d.cacheReadTokens + d.cacheWriteTokens,
      costUsd: d.estimatedCostUsd,
    }));

    // 若检测到 Claude Code 走 DeepSeek API 或自定义第三方 API，不再按 Anthropic 5 小时订阅美元上限误报
    if (
      report.backendProvider === "deepseek" ||
      report.backendProvider === "custom_api"
    ) {
      const backendLabel =
        report.backendProvider === "deepseek" ? "DeepSeek API" : "自定义 API";
      const modelTag = report.backendModel ? ` · ${report.backendModel}` : "";

      return {
        kind: "quota",
        sourceMode: "local_log",
        periodLabel: `今日用量（后端：${backendLabel}）`,
        usedValue: report.todayTokens,
        limitValue: null,
        unit: "tokens",
        usagePercent: null,
        resetAt: null,
        todaySummary: `今日 ${report.todayRequests} 次 · ${formatTokens(
          report.todayTokens
        )} tokens`,
        weekSummary: `近 7 天 ${report.weekRequests} 次 · ${formatTokens(
          report.weekTokens
        )} tokens`,
        dailySeries,
        summaryText: `今日 ${formatTokens(report.todayTokens)} tokens`,
        detailText: `后端 ${backendLabel}${modelTag} · 今日 ${report.todayRequests} 次 · 近 7 天 ${formatTokens(
          report.weekTokens
        )}（真实扣费见余额卡片）`,
      };
    }

    // Anthropic 官方订阅 / API 模式：展示 5 小时滚动窗口估算与重置倒计时
    const budgetUsd =
      typeof ctx.config.windowBudgetUsd === "number" &&
      ctx.config.windowBudgetUsd > 0
        ? ctx.config.windowBudgetUsd
        : 15;
    const percent = Math.min(100, (report.window5hCostUsd / budgetUsd) * 100);

    return {
      kind: "quota",
      sourceMode: "local_log",
      periodLabel: "5 小时窗口（日志估算）",
      usedValue: Number(report.window5hCostUsd.toFixed(4)),
      limitValue: budgetUsd,
      unit: "USD",
      usagePercent: Number(percent.toFixed(1)),
      resetAt: report.window5hResetAt,
      todaySummary: `今日 ${report.todayRequests} 次 · ${formatTokens(
        report.todayTokens
      )} tokens · 约 ${formatMoney(report.todayCostUsd, "USD")}`,
      weekSummary: `近 7 天 ${report.weekRequests} 次 · 约 ${formatMoney(
        report.weekCostUsd,
        "USD"
      )}`,
      estimatedCostUsd: report.todayCostUsd,
      dailySeries,
      summaryText: `${formatMoney(report.window5hCostUsd, "USD")} / ${formatMoney(
        budgetUsd,
        "USD"
      )}`,
      detailText: `今日约 ${formatMoney(report.todayCostUsd, "USD")}（${formatTokens(
        report.todayTokens
      )} tokens）· 扫描 ${report.scannedFiles} 个日志`,
    };
  },
};
