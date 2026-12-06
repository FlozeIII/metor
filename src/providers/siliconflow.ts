import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface SiliconFlowUserResp {
  code?: number;
  message?: string;
  status?: boolean;
  data?: {
    name?: string;
    balance?: string | number;
    chargeBalance?: string | number;
    totalBalance?: string | number;
  };
}

export const siliconflowProvider: ProviderAdapter = {
  meta: {
    id: "siliconflow",
    name: "硅基流动（SiliconFlow）",
    shortName: "硅基流动",
    category: "api_balance",
    accentColor: "#8b5cf6",
    description:
      "调用硅基流动官方 /v1/user/info 接口，支持国内站（CNY）与国际站（USD），精准区分充值与赠送余额。",
    requiresSecret: true,
    secretLabel: "SiliconFlow API Key",
    secretPlaceholder: "sk-...",
    secretHelp: "可在 cloud.siliconflow.cn 创建 API 密钥。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.siliconflow.cn",
    defaultLowBalanceThreshold: 10,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置硅基流动 API Key");
    }

    const rawBase = (ctx.config.baseUrl || "https://api.siliconflow.cn")
      .trim()
      .replace(/\/+$/, "");
    const base = rawBase.endsWith("/v1") ? rawBase.slice(0, -3) : rawBase;
    const currency = base.toLowerCase().includes(".com") ? "USD" : "CNY";

    const resp = await bridge.httpRequest({
      url: `${base}/v1/user/info`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (!resp.ok) {
      throw new Error(
        `硅基流动接口返回 HTTP ${resp.status}: ${resp.body.slice(0, 140)}`
      );
    }

    const parsed = JSON.parse(resp.body) as SiliconFlowUserResp;
    if (parsed.status === false || !parsed.data) {
      throw new Error(parsed.message || "无法解析硅基流动账户信息");
    }

    const total = Number(parsed.data.totalBalance ?? parsed.data.balance ?? 0) || 0;
    const charge = Number(parsed.data.chargeBalance ?? 0) || 0;
    const gift = Number(parsed.data.balance ?? 0) || 0;

    const parts: string[] = [];
    if (charge > 0) parts.push(`充值 ${formatMoney(charge, currency)}`);
    if (gift > 0) parts.push(`赠送 ${formatMoney(gift, currency)}`);
    if (parts.length === 0) parts.push("余额已用尽");

    return {
      kind: "balance",
      primaryCurrency: currency,
      totalBalance: Number(total.toFixed(4)),
      toppedUpBalance: Number(charge.toFixed(4)),
      grantedBalance: Number(gift.toFixed(4)),
      isAvailable: total > 0,
      currencies: [
        {
          currency,
          totalBalance: Number(total.toFixed(4)),
          toppedUpBalance: Number(charge.toFixed(4)),
          grantedBalance: Number(gift.toFixed(4)),
        },
      ],
      summaryText: formatMoney(total, currency),
      detailText: parts.join(" · "),
    };
  },
};
