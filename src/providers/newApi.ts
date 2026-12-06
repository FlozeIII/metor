import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

const ONE_API_QUOTA_PER_USD = 500_000;

interface OneApiSelfResp {
  success?: boolean;
  message?: string;
  data?: {
    quota?: number;
    used_quota?: number;
    username?: string;
  };
}

interface BillingSubscriptionResp {
  hard_limit_usd?: number;
  system_hard_limit_usd?: number;
  has_payment_method?: boolean;
}

interface BillingUsageResp {
  total_usage?: number; // 单位通常是美分（cents）
}

export const newApiProvider: ProviderAdapter = {
  meta: {
    id: "new_api",
    name: "New API / One API 中转站",
    shortName: "中转站",
    category: "api_balance",
    accentColor: "#a855f7",
    description:
      "兼容主流 New API / One API 及 OpenAI 兼容中转站。支持 API Key 查账单接口，或填写系统访问令牌 + User ID 查询账号总余额。",
    requiresSecret: true,
    secretLabel: "API Key 或系统访问令牌",
    secretPlaceholder: "sk-... 或中转站 Access Token",
    secretHelp: "若中转站关闭了 /v1/dashboard/billing 接口，可填写个人设置里的系统访问令牌和 User ID。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.example.com",
    supportsUserId: true,
    defaultLowBalanceThreshold: 5,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置中转站密钥");
    }
    const rawBase = (ctx.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!rawBase) {
      throw new Error("请填写中转站基础地址（例如 https://api.example.com）");
    }
    const base = rawBase.endsWith("/v1") ? rawBase.slice(0, -3) : rawBase;
    const userId = (ctx.config.userId || "").trim();

    // 路径 1：提供了 User ID，优先调用 /api/user/self（New API / One API 账号总余额）
    if (userId) {
      const resp = await bridge.httpRequest({
        url: `${base}/api/user/self`,
        method: "GET",
        headers: {
          Authorization: `Bearer ${ctx.secretToken}`,
          "New-Api-User": userId,
          "Rix-Api-User": userId,
          Accept: "application/json",
        },
        proxyUrl: ctx.proxyUrl,
      });

      if (!resp.ok) {
        throw new Error(`中转站 /api/user/self 返回 HTTP ${resp.status}`);
      }
      const parsed = JSON.parse(resp.body) as OneApiSelfResp;
      if (parsed.success === false || !parsed.data) {
        throw new Error(parsed.message || "无法读取中转站用户信息");
      }

      const remainingUsd = (parsed.data.quota ?? 0) / ONE_API_QUOTA_PER_USD;
      const usedUsd = (parsed.data.used_quota ?? 0) / ONE_API_QUOTA_PER_USD;

      return {
        kind: "balance",
        primaryCurrency: "USD",
        totalBalance: Number(remainingUsd.toFixed(4)),
        usedTotal: Number(usedUsd.toFixed(4)),
        isAvailable: remainingUsd > 0,
        currencies: [
          {
            currency: "USD",
            totalBalance: Number(remainingUsd.toFixed(4)),
            usedTotal: Number(usedUsd.toFixed(4)),
          },
        ],
        summaryText: formatMoney(remainingUsd, "USD"),
        detailText: `累计已用 ${formatMoney(usedUsd, "USD")}${
          parsed.data.username ? ` · 用户 ${parsed.data.username}` : ""
        }`,
      };
    }

    // 路径 2：使用 API Key 调用 OpenAI 兼容额度查询接口
    const subResp = await bridge.httpRequest({
      url: `${base}/v1/dashboard/billing/subscription`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    if (!subResp.ok) {
      throw new Error(
        `该中转站不支持直接用 API Key 查额度（HTTP ${subResp.status}），可尝试填写「系统访问令牌 + User ID」`
      );
    }

    const subData = JSON.parse(subResp.body) as BillingSubscriptionResp;
    const totalGranted =
      subData.hard_limit_usd ?? subData.system_hard_limit_usd ?? 0;

    const end = new Date();
    const start = new Date(end.getTime() - 99 * 86_400_000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);

    let usedUsd = 0;
    try {
      const usageResp = await bridge.httpRequest({
        url: `${base}/v1/dashboard/billing/usage?start_date=${fmt(start)}&end_date=${fmt(end)}`,
        method: "GET",
        headers: {
          Authorization: `Bearer ${ctx.secretToken}`,
          Accept: "application/json",
        },
        proxyUrl: ctx.proxyUrl,
      });
      if (usageResp.ok) {
        const usageData = JSON.parse(usageResp.body) as BillingUsageResp;
        usedUsd = (usageData.total_usage ?? 0) / 100;
      }
    } catch {
      // 部分中转站仅开放 subscription，不中断展示
    }

    const remainingUsd = Math.max(0, totalGranted - usedUsd);
    return {
      kind: "balance",
      primaryCurrency: "USD",
      totalBalance: Number(remainingUsd.toFixed(4)),
      usedTotal: Number(usedUsd.toFixed(4)),
      isAvailable: remainingUsd > 0,
      currencies: [
        {
          currency: "USD",
          totalBalance: Number(remainingUsd.toFixed(4)),
          usedTotal: Number(usedUsd.toFixed(4)),
        },
      ],
      summaryText: formatMoney(remainingUsd, "USD"),
      detailText: `总额 ${formatMoney(totalGranted, "USD")} · 已用 ${formatMoney(usedUsd, "USD")}`,
    };
  },
};
