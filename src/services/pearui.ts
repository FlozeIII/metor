import type {
  AccountRecord,
  AppSettings,
  BalancePayload,
  ExchangeRatesCache,
  ParsedSnapshot,
  PearuiWidgetPayload,
  QuotaPayload,
  SnapshotPayload,
} from "../types/quota";
import { getProvider, parseAccountConfig } from "../providers/registry";
import { bridge } from "./bridge";
import { convertCurrency, formatMoney } from "./exchangeRate";
import { computeSummaryTotals, formatCountdown } from "./store";

const ON_CLICK_COMMAND = "metor://toggle";
const MAX_TEXT_CHARS = 40;
const MAX_TOOLTIP_CHARS = 2400;
const MAX_TOOLTIP_ACCOUNTS = 10;
const MAX_ERROR_CHARS = 48;

interface ValidEntry {
  acc: AccountRecord;
  payload: SnapshotPayload;
}

interface QuotaEntry {
  acc: AccountRecord;
  payload: QuotaPayload;
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("")}…`;
}

function validPayload(
  acc: AccountRecord,
  snapshots: Record<string, ParsedSnapshot>
): SnapshotPayload | null {
  const snap = snapshots[acc.id];
  if (!snap || snap.record.status !== "ok" || !snap.payload) return null;
  return snap.payload;
}

function compactNumber(value: number, trimTrailingZero = false): string {
  const abs = Math.abs(value);
  let text: string;
  if (abs >= 1_000_000) text = `${(value / 1_000_000).toFixed(1)}M`;
  else if (abs >= 1_000) text = `${(value / 1_000).toFixed(1)}k`;
  else text = String(Math.round(value));
  return trimTrailingZero ? text.replace(/\.0(?=[kM])/, "") : text;
}

/** 紧凑配额标签：百分比型显示剩余，带上限显示比值，无上限显示已用量 */
function formatCompactQuotaBadge(
  _acc: AccountRecord,
  payload: SnapshotPayload,
  percentDigits: 0 | 1 = 0
): string {
  if (payload.kind === "balance") {
    return formatMoney(payload.totalBalance, payload.primaryCurrency);
  }
  // unit 为 % 时 usagePercent 语义是「已用百分比」，展示需换算成剩余
  if (payload.unit === "%" && typeof payload.usagePercent === "number") {
    const remaining = Math.max(0, Math.min(100, 100 - payload.usagePercent));
    return `${remaining.toFixed(percentDigits).replace(/\.0$/, "")}%`;
  }
  if (
    payload.limitValue !== null &&
    payload.limitValue > 0 &&
    payload.unit !== "%"
  ) {
    return `${compactNumber(payload.usedValue)}/${compactNumber(
      payload.limitValue,
      true
    )}`;
  }
  return compactNumber(payload.usedValue);
}

function pickQuotaEntry(entries: ValidEntry[]): QuotaEntry | null {
  const quotas = entries.filter(
    (e): e is QuotaEntry => e.payload.kind === "quota"
  );
  if (quotas.length === 0) return null;
  const percentOnes = quotas.filter(
    (e) => typeof e.payload.usagePercent === "number"
  );
  if (percentOnes.length === 0) return quotas[0];
  return percentOnes.reduce((best, cur) =>
    (cur.payload.usagePercent ?? 0) > (best.payload.usagePercent ?? 0)
      ? cur
      : best
  );
}

function computeStatus(
  enabled: AccountRecord[],
  snapshots: Record<string, ParsedSnapshot>
): "ok" | "warn" | "error" {
  let okCount = 0;
  let errCount = 0;
  let warnCount = 0;
  for (const acc of enabled) {
    const snap = snapshots[acc.id];
    if (!snap) continue;
    if (snap.record.status === "error" || !snap.payload) {
      errCount += 1;
      continue;
    }
    okCount += 1;
    const cfg = parseAccountConfig(acc.configJson);
    const payload = snap.payload;
    if (payload.kind === "balance") {
      if (
        !payload.isAvailable ||
        (typeof cfg.lowBalanceThreshold === "number" &&
          payload.totalBalance <= cfg.lowBalanceThreshold)
      ) {
        warnCount += 1;
      }
    } else if (
      typeof payload.usagePercent === "number" &&
      typeof cfg.highUsagePercentThreshold === "number" &&
      payload.usagePercent >= cfg.highUsagePercentThreshold
    ) {
      warnCount += 1;
    }
  }
  if (errCount > 0 && okCount === 0) return "error";
  if (warnCount > 0 || errCount > 0) return "warn";
  return "ok";
}

function normalizeCurrency(currency: string): string {
  const upper = currency.toUpperCase();
  return upper === "RMB" ? "CNY" : upper;
}

function convertedBalance(
  payload: BalancePayload,
  settings: AppSettings,
  rates: ExchangeRatesCache
): number {
  if (payload.currencies.length === 0) {
    return convertCurrency(
      payload.totalBalance,
      payload.primaryCurrency,
      settings.displayCurrency,
      rates
    );
  }
  return payload.currencies.reduce(
    (sum, cur) =>
      sum +
      convertCurrency(
        cur.totalBalance,
        cur.currency,
        settings.displayCurrency,
        rates
      ),
    0
  );
}

function condenseError(
  providerId: AccountRecord["providerId"],
  message: string | null
): string {
  const raw = (message ?? "").trim();
  if (!raw) return "刷新失败";
  if (/bl auth login|未登录|过期/.test(raw)) {
    return providerId === "qwen_token_plan"
      ? "登录已过期，点击打开面板可一键重登"
      : "登录已过期，请检查账号凭据";
  }
  return truncateChars(raw.replace(/\s+/g, " "), MAX_ERROR_CHARS);
}

function formatLocalHHmm(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function buildTooltip(
  enabled: AccountRecord[],
  snapshots: Record<string, ParsedSnapshot>,
  settings: AppSettings,
  rates: ExchangeRatesCache
): string {
  const lines: string[] = [];
  for (const acc of enabled.slice(0, MAX_TOOLTIP_ACCOUNTS)) {
    const snap = snapshots[acc.id];
    if (!snap) {
      lines.push(`${acc.name}: 尚未刷新`);
      continue;
    }
    if (snap.record.status === "error" || !snap.payload) {
      lines.push(
        `${acc.name}: ${condenseError(acc.providerId, snap.record.errorMessage)}`
      );
      continue;
    }
    const payload = snap.payload;
    if (payload.kind === "balance") {
      let line = `${acc.name}: ${payload.summaryText}`;
      if (
        normalizeCurrency(payload.primaryCurrency) !== settings.displayCurrency
      ) {
        const converted = convertedBalance(payload, settings, rates);
        line += ` (≈ ${formatMoney(converted, settings.displayCurrency)})`;
      }
      lines.push(line);
    } else {
      let line = `${acc.name}: ${payload.summaryText}`;
      const countdown = payload.resetAt
        ? formatCountdown(payload.resetAt)
        : null;
      if (countdown) line += ` · ${countdown}`;
      lines.push(line);
    }
  }
  if (enabled.length > MAX_TOOLTIP_ACCOUNTS) {
    lines.push(`… 等共 ${enabled.length} 项`);
  }

  let latestTs = 0;
  for (const acc of enabled) {
    const snap = snapshots[acc.id];
    if (!snap) continue;
    const ts = new Date(snap.record.fetchedAt).getTime();
    if (!Number.isNaN(ts) && ts > latestTs) latestTs = ts;
  }
  lines.push(
    latestTs > 0
      ? `更新于 ${formatLocalHHmm(new Date(latestTs))} · 点击展开面板`
      : "尚未刷新 · 点击展开面板"
  );

  return truncateChars(lines.join("\n"), MAX_TOOLTIP_CHARS);
}

export function buildPearuiWidgetPayload(
  accounts: AccountRecord[],
  snapshots: Record<string, ParsedSnapshot>,
  settings: AppSettings,
  rates: ExchangeRatesCache
): PearuiWidgetPayload {
  const enabled = accounts
    .filter((a) => a.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  if (enabled.length === 0) {
    return {
      text: "Metor",
      tooltip: "Metor · 尚未配置 AI 监控账号\n点击展开面板",
      status: "ok",
      onClickCommand: ON_CLICK_COMMAND,
    };
  }

  const entries: ValidEntry[] = [];
  for (const acc of enabled) {
    const payload = validPayload(acc, snapshots);
    if (payload) entries.push({ acc, payload });
  }

  const summary = computeSummaryTotals(accounts, snapshots, settings, rates);
  const balanceText =
    summary.balanceAccountCount > 0 ? summary.formattedTotal : "";

  let text: string;
  if (settings.pearuiDisplayStyle === "balance_only") {
    if (balanceText) {
      text = balanceText;
    } else {
      const firstQuota = entries.find((e) => e.payload.kind === "quota");
      text = firstQuota
        ? formatCompactQuotaBadge(firstQuota.acc, firstQuota.payload)
        : `AI · ${enabled.length}`;
    }
  } else if (settings.pearuiDisplayStyle === "pinned_account") {
    const pinned =
      enabled.find((a) => a.id === settings.pearuiPinnedAccountId) ??
      enabled[0];
    const shortLabel = getProvider(pinned.providerId).meta.shortName;
    const snap = snapshots[pinned.id];
    if (snap && (snap.record.status === "error" || !snap.payload)) {
      text = `${shortLabel} 异常`;
    } else {
      const payload = validPayload(pinned, snapshots);
      text = payload
        ? `${shortLabel} ${formatCompactQuotaBadge(pinned, payload, 1)}`
        : `${shortLabel} 尚未刷新`;
    }
  } else {
    const quotaEntry = pickQuotaEntry(entries);
    const quotaBadge = quotaEntry
      ? formatCompactQuotaBadge(quotaEntry.acc, quotaEntry.payload)
      : "";
    text =
      balanceText && quotaBadge
        ? `${balanceText} · ${quotaBadge}`
        : balanceText || quotaBadge || `AI · ${enabled.length}`;
  }

  return {
    text: truncateChars(text.replace(/\s+/g, " ").trim(), MAX_TEXT_CHARS),
    tooltip: buildTooltip(enabled, snapshots, settings, rates),
    status: computeStatus(enabled, snapshots),
    onClickCommand: ON_CLICK_COMMAND,
  };
}

export async function syncPearuiIfEnabled(
  accounts: AccountRecord[],
  snapshots: Record<string, ParsedSnapshot>,
  settings: AppSettings,
  rates: ExchangeRatesCache
): Promise<void> {
  if (!settings.pearuiEnabled) return;
  try {
    const payload = buildPearuiWidgetPayload(
      accounts,
      snapshots,
      settings,
      rates
    );
    await bridge.pearuiSyncWidget(payload);
  } catch {
    // PearUI 目录暂不可写或宿主未安装时静默跳过，不打断主刷新流程
  }
}
