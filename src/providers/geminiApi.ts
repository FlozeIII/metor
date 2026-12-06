import { bridge } from "../services/bridge";
import type { QuotaPayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface GeminiModelsResponse {
  models?: Array<{ name?: string }>;
}

export const geminiApiProvider: ProviderAdapter = {
  meta: {
    id: "gemini_api",
    name: "Gemini API / AI Studio",
    shortName: "Gemini API",
    category: "subscription_tool",
    accentColor: "#06b6d4",
    description:
      "校验 Google AI Studio / Gemini API Key 连通性、响应延迟与可用状态（注：Google 暂未向普通 API Key 开放实时账单余额接口）。",
    requiresSecret: true,
    secretLabel: "Gemini API Key",
    secretPlaceholder: "AIza...",
    secretHelp: "可在 aistudio.google.com 获取，或通过「自动探测」导入本机 GEMINI_API_KEY。",
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<QuotaPayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置 Gemini API Key");
    }

    const start = performance.now();
    const resp = await bridge.httpRequest({
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=5",
      method: "GET",
      headers: {
        "x-goog-api-key": ctx.secretToken,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });
    const latencyMs = Math.round(performance.now() - start);

    if (resp.status === 429) {
      return {
        kind: "quota",
        sourceMode: "health_check",
        periodLabel: "API Key 限流状态",
        usedValue: 100,
        limitValue: 100,
        unit: "%",
        usagePercent: 100,
        summaryText: "已触发限流 (429)",
        detailText: `响应 ${latencyMs}ms · 当前密钥已触发 Google 速率/配额限制`,
      };
    }

    if (!resp.ok) {
      throw new Error(
        `Gemini API 返回 HTTP ${resp.status}: ${resp.body.slice(0, 140)}`
      );
    }

    let modelCount = 0;
    try {
      const parsed = JSON.parse(resp.body) as GeminiModelsResponse;
      modelCount = parsed.models?.length ?? 0;
    } catch {
      // 忽略解析异常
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
      detailText: `已连通 Google AI Studio（返回 ${modelCount} 个模型样本）；实时账单需在 Google Cloud 控制台查看`,
    };
  },
};
