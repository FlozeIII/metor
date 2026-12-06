import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalanceBreakdown, BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

interface DeepSeekBalanceResponse {
  is_available?: boolean;
  balance_infos?: Array<{
    currency?: string;
    total_balance?: string | number;
    granted_balance?: string | number;
    topped_up_balance?: string | number;
  }>;
}

interface FallbackSubResp {
  hard_limit_usd?: number;
  system_hard_limit_usd?: number;
}

interface FallbackUsageResp {
  total_usage?: number;
}

/** 剥离 /anthropic、/v1、/beta 等推理子路径，还原官方或中转站根域名 */
function normalizeRootOrigin(rawBaseUrl?: string): string {
  const trimmed = (rawBaseUrl || "https://api.deepseek.com").trim();
  if (!trimmed) return "https://api.deepseek.com";
  try {
    const parsed = new URL(trimmed);
    // 官方 DeepSeek（含 /anthropic、/v1、/beta 等）余额接口永远在根路径 /user/balance
    if (parsed.hostname.endsWith("deepseek.com")) {
      return parsed.origin;
    }
    const cleanPath = parsed.pathname
      .replace(/\/+(anthropic|v1|beta)\/?$/i, "")
      .replace(/\/+$/, "");
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return trimmed
      .replace(/\/+(anthropic|v1|beta)\/?$/i, "")
      .replace(/\/+$/, "");
  }
}

export const deepseekProvider: ProviderAdapter = {
  meta: {
    id: "deepseek",
    name: "DeepSeek / DeepSeek Harness",
    shortName: "DeepSeek",
    category: "api_balance",
    accentColor: "#38bdf8",
    description:
      "调用 DeepSeek 官方余额接口（自动兼容 /anthropic 与 /v1 路径及中转站回退），精准区分充值余额与赠送余额。",
    requiresSecret: true,
    secretLabel: "DeepSeek API Key",
    secretPlaceholder: "sk-...",
    secretHelp:
      "可在 platform.deepseek.com 创建，或通过「自动探测」导入本机 DEEPSEEK_API_KEY。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.deepseek.com",
    defaultLowBalanceThreshold: 10,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    if (!ctx.secretToken) {
      throw new Error("未配置 DeepSeek API Key");
    }

    const root = normalizeRootOrigin(ctx.config.baseUrl);
    const balanceUrl = `${root}/user/balance`;
    const resp = await bridge.httpRequest({
      url: balanceUrl,
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.secretToken}`,
        Accept: "application/json",
      },
      proxyUrl: ctx.proxyUrl,
    });

    // 若返回 404 且非官方域名，尝试按 New API / One API 中转站账单接口自动回退
    if (resp.status === 404) {
      const subResp = await bridge.httpRequest({
        url: `${root}/v1/dashboard/billing/subscription`,
        method: "GET",
        headers: {
          Authorization: `Bearer ${ctx.secretToken}`,
          Accept: "application/json",
        },
        proxyUrl: ctx.proxyUrl,
      });

      if (subResp.ok) {
        const subData = JSON.parse(subResp.body) as FallbackSubResp;
        const totalGranted =
          subData.hard_limit_usd ?? subData.system_hard_limit_usd ?? 0;

        let usedUsd = 0;
        try {
          const end = new Date();
          const start = new Date(end.getTime() - 99 * 86_400_000);
          const fmt = (d: Date) => d.toISOString().slice(0, 10);
          const usageResp = await bridge.httpRequest({
            url: `${root}/v1/dashboard/billing/usage?start_date=${fmt(start)}&end_date=${fmt(end)}`,
            method: "GET",
            headers: {
              Authorization: `Bearer ${ctx.secretToken}`,
              Accept: "application/json",
            },
            proxyUrl: ctx.proxyUrl,
          });
          if (usageResp.ok) {
            const usageData = JSON.parse(usageResp.body) as FallbackUsageResp;
            usedUsd = (usageData.total_usage ?? 0) / 100;
          }
        } catch {
          // 忽略 usage 接口不可用的情况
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
      }

      throw new Error(
        `接口 404（${root} 不支持 /user/balance，若为第三方中转站请点右上角 ⚙ 改为「中转站」并填写 Access Token + User ID）`
      );
    }

    if (!resp.ok) {
      throw new Error(
        `DeepSeek 接口返回 HTTP ${resp.status}: ${resp.body.slice(0, 160)}`
      );
    }

    let data: DeepSeekBalanceResponse;
    try {
      data = JSON.parse(resp.body) as DeepSeekBalanceResponse;
    } catch {
      throw new Error("DeepSeek 返回内容不是合法 JSON");
    }

    const infos = data.balance_infos ?? [];
    if (infos.length === 0) {
      return {
        kind: "balance",
        primaryCurrency: "CNY",
        totalBalance: 0,
        isAvailable: Boolean(data.is_available),
        currencies: [],
        summaryText: "¥0.00",
        detailText: "账户暂无余额信息",
      };
    }

    const currencies: BalanceBreakdown[] = infos.map((item) => ({
      currency: (item.currency || "CNY").toUpperCase(),
      totalBalance: Number(item.total_balance ?? 0) || 0,
      toppedUpBalance: Number(item.topped_up_balance ?? 0) || 0,
      grantedBalance: Number(item.granted_balance ?? 0) || 0,
    }));

    const primary =
      currencies.find((c) => c.totalBalance > 0) ??
      currencies.find((c) => c.currency === "CNY") ??
      currencies[0];

    const detailParts: string[] = [];
    if (typeof primary.toppedUpBalance === "number") {
      detailParts.push(
        `充值 ${formatMoney(primary.toppedUpBalance, primary.currency)}`
      );
    }
    if (
      typeof primary.grantedBalance === "number" &&
      primary.grantedBalance > 0
    ) {
      detailParts.push(
        `赠送 ${formatMoney(primary.grantedBalance, primary.currency)}`
      );
    }
    if (currencies.length > 1) {
      const others = currencies
        .filter((c) => c.currency !== primary.currency)
        .map((c) => formatMoney(c.totalBalance, c.currency))
        .join(" / ");
      detailParts.push(`另含 ${others}`);
    }

    return {
      kind: "balance",
      primaryCurrency: primary.currency,
      totalBalance: primary.totalBalance,
      toppedUpBalance: primary.toppedUpBalance,
      grantedBalance: primary.grantedBalance,
      isAvailable: Boolean(data.is_available),
      currencies,
      summaryText: formatMoney(primary.totalBalance, primary.currency),
      detailText: detailParts.join(" · ") || "状态正常",
    };
  },
};
