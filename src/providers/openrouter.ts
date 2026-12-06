import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface OpenRouterCreditsResp {
  data?: {
    total_credits?: number;
    total_usage?: number;
  };
}

interface OpenRouterKeyResp {
  data?: {
    label?: string;
    usage?: number;
    limit?: number | null;
    limit_remaining?: number | null;
    is_free_tier?: boolean;
  };
}

export const openrouterProvider: ProviderAdapter = {
  meta: {
    id: "openrouter",
    name: "OpenRouter",
    shortName: "OpenRouter",
    category: "api_balance",
    accentColor: "#10b981",
    description: "调用 OpenRouter 官方 credits / key 接口，支持查询账户总余额与单 Key 限额。",
    requiresSecret: true,
    secretLabel: "OpenRouter API Key",
    secretPlaceholder: "sk-or-v1-...",
    secretHelp: "普通 Key 可查该 Key 限额与用量；管理 Key 可查账户总余额。",
    defaultLowBalanceThreshold: 5,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置 OpenRouter API Key");
    }

    const creditsResp = await bridge.httpRequest({
      url: "https://openrouter.ai/api/v1/credits",
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (creditsResp.ok) {
      const parsed = JSON.parse(creditsResp.body) as OpenRouterCreditsResp;
      const total = parsed.data?.total_credits ?? 0;
      const used = parsed.data?.total_usage ?? 0;
      const remaining = Math.max(0, total - used);
      return {
        kind: "balance",
        primaryCurrency: "USD",
        totalBalance: Number(remaining.toFixed(4)),
        usedTotal: Number(used.toFixed(4)),
        isAvailable: remaining > 0,
        currencies: [
          {
            currency: "USD",
            totalBalance: Number(remaining.toFixed(4)),
            usedTotal: Number(used.toFixed(4)),
          },
        ],
        summaryText: formatMoney(remaining, "USD"),
        detailText: `累计充值 ${formatMoney(total, "USD")} · 已用 ${formatMoney(used, "USD")}`,
      };
    }

    const keyResp = await bridge.httpRequest({
      url: "https://openrouter.ai/api/v1/key",
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (!keyResp.ok) {
      throw new Error(`OpenRouter 接口返回 HTTP ${keyResp.status}`);
    }

    const keyData = (JSON.parse(keyResp.body) as OpenRouterKeyResp).data;
    const used = keyData?.usage ?? 0;
    const remaining = keyData?.limit_remaining ?? 0;
    const hasLimit = typeof keyData?.limit === "number";

    return {
      kind: "balance",
      primaryCurrency: "USD",
      totalBalance: Number(remaining.toFixed(4)),
      usedTotal: Number(used.toFixed(4)),
      isAvailable: !hasLimit || remaining > 0,
      currencies: [
        {
          currency: "USD",
          totalBalance: Number(remaining.toFixed(4)),
          usedTotal: Number(used.toFixed(4)),
        },
      ],
      summaryText: hasLimit
        ? formatMoney(remaining, "USD")
        : `已用 ${formatMoney(used, "USD")}`,
      detailText: hasLimit
        ? `Key 上限 ${formatMoney(keyData?.limit ?? 0, "USD")} · 已用 ${formatMoney(used, "USD")}`
        : `该 Key 未设单独上限 · 已用 ${formatMoney(used, "USD")}`,
    };
  },
};
