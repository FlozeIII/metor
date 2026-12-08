import { bridge } from "../services/bridge";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

export const qwenTokenPlanProvider: ProviderAdapter = {
  meta: {
    id: "qwen_token_plan",
    name: "百炼 Token Plan（官方剩余额度）",
    shortName: "千问 Token Plan",
    category: "subscription_tool",
    accentColor: "#8b5cf6",
    description:
      "无需填 API Key 或 Cookie。通过阿里云百炼官方 CLI（bl）后台静默获取个人版 Token Plan 5 小时 / 每周 / 每月官方精确使用率与重置倒计时。",
    requiresSecret: false,
    supportsCustomDir: true,
    customDirPlaceholder: "留空自动探测 bl CLI，或填 bl.exe / bl.cmd 路径",
    defaultHighUsagePercent: 85,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    const report = await bridge.fetchBailianTokenPlan(ctx.config.customDir);
    if (!report.cliInstalled || !report.authenticated) {
      throw new Error(report.note);
    }

    let primaryPercent: number;
    let periodLabel: string;
    let resetAt: string | null;
    let primaryDim: "5h" | "1w" | "1m";
    if (report.per5hPercent !== null) {
      primaryPercent = report.per5hPercent;
      periodLabel = "5 小时滚动配额（官方）";
      resetAt = report.per5hResetAt;
      primaryDim = "5h";
    } else if (report.per1wPercent !== null) {
      primaryPercent = report.per1wPercent;
      periodLabel = "本周滚动配额（官方）";
      resetAt = report.per1wResetAt;
      primaryDim = "1w";
    } else if (report.per1mPercent !== null) {
      primaryPercent = report.per1mPercent;
      periodLabel = "本月配额（官方）";
      resetAt = report.per1mResetAt;
      primaryDim = "1m";
    } else {
      throw new Error(report.note || "bl CLI 未返回可用百分比数据");
    }

    const usedPercent = Math.max(
      0,
      Math.min(100, Number(primaryPercent.toFixed(1)))
    );
    const remainingPercent = Math.max(
      0,
      Math.min(100, Number((100 - usedPercent).toFixed(1)))
    );

    const primaryShortLabel =
      primaryDim === "5h"
        ? "5h 官方配额"
        : primaryDim === "1w"
          ? "本周官方配额"
          : "本月官方配额";
    const detailParts: string[] = [primaryShortLabel];
    if (primaryDim !== "5h" && report.per5hPercent !== null) {
      detailParts.push(`5h 已用 ${report.per5hPercent.toFixed(1)}%`);
    }
    if (primaryDim !== "1w" && report.per1wPercent !== null) {
      detailParts.push(`周已用 ${report.per1wPercent.toFixed(1)}%`);
    }
    if (primaryDim !== "1m" && report.per1mPercent !== null) {
      detailParts.push(`月已用 ${report.per1mPercent.toFixed(1)}%`);
    }
    if (report.planTier) {
      detailParts.push(`套餐 ${report.planTier}`);
    }

    return {
      kind: "quota",
      sourceMode: "api",
      periodLabel,
      usedValue: usedPercent,
      limitValue: 100,
      unit: "%",
      usagePercent: usedPercent,
      resetAt,
      todaySummary:
        report.per5hPercent !== null
          ? `5h 已用 ${report.per5hPercent.toFixed(1)}%`
          : undefined,
      weekSummary:
        report.per1wPercent !== null
          ? `本周已用 ${report.per1wPercent.toFixed(1)}%`
          : undefined,
      summaryText: `剩余 ${remainingPercent.toFixed(1)}%（已用 ${usedPercent.toFixed(
        1
      )}%）`,
      detailText:
        detailParts.length > 0 ? detailParts.join(" · ") : report.note,
    };
  },
};
