import { bridge } from "../services/bridge";
import { formatMoney } from "../services/exchangeRate";
import type { BalancePayload } from "../types/quota";
import type { ProviderAdapter, ProviderFetchContext } from "./types";

/** 按点号路径（如 data.balance 或 balance_infos.0.total_balance）安全提取 JSON 数值 */
function extractByPath(obj: unknown, path: string): unknown {
  const segments = path
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  let cur: unknown = obj;
  for (const seg of segments) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (Number.isNaN(idx)) return undefined;
      cur = cur[idx];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

export const customHttpProvider: ProviderAdapter = {
  meta: {
    id: "custom_http",
    name: "自定义 HTTP / JSON 接口",
    shortName: "自定义",
    category: "api_balance",
    accentColor: "#ec4899",
    description:
      "万能扩展适配器：填任意返回 JSON 的余额接口 URL、请求头密钥和取值路径（如 data.balance），零代码接入任意小众平台或中转站。",
    requiresSecret: false,
    secretLabel: "认证密钥 / Token（可选）",
    secretPlaceholder: "如需鉴权请填写密钥，将自动注入请求头",
    secretHelp: "密钥加密保存在 Windows 凭据管理器中；留空则不发送鉴权头。",
    supportsBaseUrl: true,
    defaultBaseUrl: "https://api.example.com/v1/user/balance",
    supportsCustomHttp: true,
    defaultLowBalanceThreshold: 5,
  },

  async fetchQuota(ctx: ProviderFetchContext): Promise<BalancePayload> {
    const url = (ctx.config.baseUrl || "").trim();
    if (!url) {
      throw new Error("请填写完整的余额查询接口 URL");
    }
    const jsonPath = (ctx.config.customJsonPath || "").trim();
    if (!jsonPath) {
      throw new Error("请填写余额在 JSON 中的取值路径（例如 data.balance）");
    }

    const currency = (ctx.config.customCurrency || "USD").toUpperCase();
    const headerName = (ctx.config.customAuthHeader || "Authorization").trim();
    const authPrefix =
      ctx.config.customAuthPrefix !== undefined
        ? ctx.config.customAuthPrefix
        : "Bearer ";

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (ctx.secretToken && headerName) {
      headers[headerName] = `${authPrefix}${ctx.secretToken}`;
    }

    const resp = await bridge.httpRequest({
      url,
      method: "GET",
      headers,
      proxyUrl: ctx.proxyUrl,
    });

    if (!resp.ok) {
      throw new Error(
        `自定义接口返回 HTTP ${resp.status}: ${resp.body.slice(0, 140)}`
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(resp.body);
    } catch {
      throw new Error("接口返回内容不是合法 JSON");
    }

    const extracted = extractByPath(parsed, jsonPath);
    const num = Number(extracted);
    if (extracted === undefined || Number.isNaN(num)) {
      throw new Error(
        `在返回 JSON 中未能按路径「${jsonPath}」读到数值（实际值: ${String(
          extracted
        )}）`
      );
    }

    return {
      kind: "balance",
      primaryCurrency: currency,
      totalBalance: Number(num.toFixed(4)),
      isAvailable: num > 0,
      currencies: [
        {
          currency,
          totalBalance: Number(num.toFixed(4)),
        },
      ],
      summaryText: formatMoney(num, currency),
      detailText: `字段 ${jsonPath}`,
    };
  },
};
