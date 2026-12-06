import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface MoonshotBalanceResp {
  code?: number;
  status?: boolean;
  message?: string;
  data?: {
    available_balance?: number;
    voucher_balance?: number;
    cash_balance?: number;
  };
}

export const moonshotProvider: ProviderAdapter = {
  meta: {
    id: "moonshot",
    name: "Moonshot / Kimi API",
    shortName: "Kimi",
    category: "api_balance",
    accentColor: "#0ea5e9",
    description:
      "调用 Moonshot 官方 /v1/users/me/balance 接口，支持国内站（CNY）与国际站（.ai 美元），区分现金与代金券余额。",
    requiresSecret: true,
    secretLabel: "Moonshot API Key",
    secretPlaceholder: "sk-...",
    secretHelp: "可在 platform.moonshot.cn 获取 API Key。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.moonshot.cn",
    defaultLowBalanceThreshold: 10,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置 Moonshot API Key");
    }

    const rawBase = (ctx.config.baseUrl || "https://api.moonshot.cn")
      .trim()
      .replace(/\/+$/, "");
    const base = rawBase.endsWith("/v1") ? rawBase.slice(0, -3) : rawBase;
    const currency = base.toLowerCase().includes(".ai") ? "USD" : "CNY";

    const resp = await bridge.httpRequest({
      url: `${base}/v1/users/me/balance`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (!resp.ok) {
      throw new Error(
        `Moonshot 接口返回 HTTP ${resp.status}: ${resp.body.slice(0, 140)}`
      );
    }

    const parsed = JSON.parse(resp.body) as MoonshotBalanceResp;
    if (parsed.status === false || !parsed.data) {
      throw new Error(parsed.message || "无法读取 Moonshot 余额数据");
    }

    const avail = Number(parsed.data.available_balance ?? 0) || 0;
    const cash = Number(parsed.data.cash_balance ?? 0) || 0;
    const voucher = Number(parsed.data.voucher_balance ?? 0) || 0;

    const parts: string[] = [];
    if (cash > 0) parts.push(`现金 ${formatMoney(cash, currency)}`);
    if (voucher > 0) parts.push(`代金券 ${formatMoney(voucher, currency)}`);

    return {
      kind: "balance",
      primaryCurrency: currency,
      totalBalance: Number(avail.toFixed(4)),
      toppedUpBalance: Number(cash.toFixed(4)),
      grantedBalance: Number(voucher.toFixed(4)),
      isAvailable: avail > 0,
      currencies: [
        {
          currency,
          totalBalance: Number(avail.toFixed(4)),
          toppedUpBalance: Number(cash.toFixed(4)),
          grantedBalance: Number(voucher.toFixed(4)),
        },
      ],
      summaryText: formatMoney(avail, currency),
      detailText: parts.join(" · ") || "状态正常",
    };
  },
};
