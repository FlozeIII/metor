import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface OpenAICostsResp {
  data?: Array<{
    start_time?: number;
    results?: Array<{
      amount?: {
        value?: number;
        currency?: string;
      };
    }>;
  }>;
}

export const openaiProvider: ProviderAdapter = {
  meta: {
    id: "openai",
    name: "OpenAI API（账单 / 状态）",
    shortName: "OpenAI",
    category: "api_balance",
    accentColor: "#14b8a6",
    description:
      "使用 OpenAI Admin Key 查询本月官方 Costs API 账单消耗；若填普通 API Key 则自动切换为密钥连通性与延迟监控。",
    requiresSecret: true,
    secretLabel: "OpenAI Admin Key / API Key",
    secretPlaceholder: "sk-admin-... 或 sk-proj-...",
    secretHelp: "官方账单接口需在 platform.openai.com 创建 Admin Key；普通 Key 可检测连通状态。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.openai.com",
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置 OpenAI Key");
    }

    const rawBase = (ctx.config.baseUrl || "https://api.openai.com")
      .trim()
      .replace(/\/+$/, "");
    const base = rawBase.endsWith("/v1") ? rawBase.slice(0, -3) : rawBase;

    // 优先尝试官方组织账单接口（仅 Admin Key 可用）
    const now = new Date();
    const monthStart = Math.floor(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() /
        1000
    );
    const costsResp = await bridge.httpRequest({
      url: `${base}/v1/organization/costs?start_time=${monthStart}&limit=31`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (costsResp.ok) {
      const parsed = JSON.parse(costsResp.body) as OpenAICostsResp;
      let totalUsd = 0;
      const dailySeries = (parsed.data ?? []).map((bucket) => {
        const daySum = (bucket.results ?? []).reduce(
          (acc, r) => acc + (Number(r.amount?.value ?? 0) || 0),
          0
        );
        totalUsd += daySum;
        const dateStr = bucket.start_time
          ? new Date(bucket.start_time * 1000).toISOString().slice(0, 10)
          : "";
        return {
          date: dateStr,
          requests: 0,
          tokens: 0,
          costUsd: Number(daySum.toFixed(4)),
        };
      });

      return {
        kind: "quota",
        sourceMode: "api",
        periodLabel: "本月官方账单（Costs API）",
        usedValue: Number(totalUsd.toFixed(4)),
        limitValue: null,
        unit: "USD",
        usagePercent: null,
        estimatedCostUsd: Number(totalUsd.toFixed(4)),
        dailySeries: dailySeries.filter((d) => d.date),
        summaryText: `本月已用 ${formatMoney(totalUsd, "USD")}`,
        detailText: "来自 OpenAI Organization Costs API",
      };
    }

    // 普通 API Key 回退至 /v1/models 健康度与限流检测
    const start = performance.now();
    const modelsResp = await bridge.httpRequest({
      url: `${base}/v1/models`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });
    const latencyMs = Math.round(performance.now() - start);

    if (modelsResp.status === 429) {
      return {
        kind: "quota",
        sourceMode: "health_check",
        periodLabel: "OpenAI 限流状态",
        usedValue: 100,
        limitValue: 100,
        unit: "%",
        usagePercent: 100,
        summaryText: "额度不足或限流 (429)",
        detailText: `响应 ${latencyMs}ms · 请检查账单余额或速率限制`,
      };
    }

    if (!modelsResp.ok) {
      throw new Error(
        `OpenAI 接口返回 HTTP ${modelsResp.status}: ${modelsResp.body.slice(0, 140)}`
      );
    }

    return {
      kind: "quota",
      sourceMode: "health_check",
      periodLabel: "API Key 健康状态",
      usedValue: 0,
      limitValue: null,
      unit: "ms",
      usagePercent: null,
      summaryText: `密钥正常 · ${latencyMs}ms`,
      detailText: "普通 Key 暂不支持官方账单查询，换用 Admin Key 可查看本月精确花费",
    };
  },
};
