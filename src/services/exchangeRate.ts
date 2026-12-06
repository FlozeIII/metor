import type { CurrencyCode, ExchangeRatesCache } from "../types/quota";
import { bridge } from "./bridge";

const CACHE_KEY = "exchange_rates_cache";
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export const FALLBACK_RATES: ExchangeRatesCache = {
  base: "USD",
  rates: {
    USD: 1,
    CNY: 7.25,
    EUR: 0.92,
    JPY: 152,
  },
  updatedAt: new Date(0).toISOString(),
  source: "fallback",
};

export function currencySymbol(currency: string): string {
  switch (currency.toUpperCase()) {
    case "CNY":
    case "RMB":
      return "¥";
    case "USD":
      return "$";
    case "EUR":
      return "€";
    case "JPY":
      return "¥";
    default:
      return `${currency.toUpperCase()} `;
  }
}

export function formatMoney(amount: number, currency: string): string {
  const sym = currencySymbol(currency);
  const abs = Math.abs(amount);
  const digits = abs < 1 && abs > 0 ? 4 : 2;
  return `${amount < 0 ? "-" : ""}${sym}${abs.toFixed(digits)}`;
}

export function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: CurrencyCode,
  cache: ExchangeRatesCache
): number {
  const from = fromCurrency.toUpperCase() === "RMB" ? "CNY" : fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (from === to) return amount;
  const fromRate = cache.rates[from];
  const toRate = cache.rates[to];
  if (!fromRate || !toRate) return amount;
  return (amount / fromRate) * toRate;
}

export async function loadExchangeRates(
  proxyUrl?: string,
  forceRefresh = false
): Promise<ExchangeRatesCache> {
  if (!forceRefresh) {
    try {
      const cachedRaw = await bridge.getSetting(CACHE_KEY);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as ExchangeRatesCache;
        const age = Date.now() - new Date(parsed.updatedAt).getTime();
        if (age >= 0 && age < CACHE_TTL_MS && parsed.rates?.CNY) {
          return parsed;
        }
      }
    } catch {
      // 忽略损坏缓存，继续尝试拉取
    }
  }

  try {
    const resp = await bridge.httpRequest({
      url: "https://open.er-api.com/v6/latest/USD",
      method: "GET",
      timeoutMs: 8000,
      proxyUrl,
    });
    if (resp.ok) {
      const json = JSON.parse(resp.body) as {
        result?: string;
        rates?: Record<string, number>;
      };
      if (json.result === "success" && json.rates?.CNY) {
        const fresh: ExchangeRatesCache = {
          base: "USD",
          rates: {
            USD: 1,
            CNY: json.rates.CNY,
            EUR: json.rates.EUR ?? FALLBACK_RATES.rates.EUR,
            JPY: json.rates.JPY ?? FALLBACK_RATES.rates.JPY,
          },
          updatedAt: new Date().toISOString(),
          source: "live",
        };
        await bridge.setSetting(CACHE_KEY, JSON.stringify(fresh));
        return fresh;
      }
    }
  } catch {
    // 离线或被拦时回退默认汇率
  }

  return FALLBACK_RATES;
}
