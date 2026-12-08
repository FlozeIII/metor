import {
  DEFAULT_SETTINGS,
  type AccountConfig,
  type AccountRecord,
  type AppSettings,
  type ExchangeRatesCache,
  type ParsedSnapshot,
  type ProviderId,
  type SnapshotPayload,
  type SnapshotRecord,
} from "../types/quota";
import { fetchAccountQuota, parseAccountConfig } from "../providers/registry";
import { evaluateAndNotify } from "./alerts";
import { bridge, isTauriRuntime } from "./bridge";
import {
  convertCurrency,
  FALLBACK_RATES,
  formatMoney,
  loadExchangeRates,
} from "./exchangeRate";

const SETTINGS_KEY = "app_settings";

export function parseSnapshot(record: SnapshotRecord): ParsedSnapshot {
  try {
    const payload = JSON.parse(record.payloadJson) as SnapshotPayload;
    return { record, payload };
  } catch {
    return { record, payload: null };
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "尚未刷新";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "未知";
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 15) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  return `${Math.floor(diffHour / 24)} 天前`;
}

export function formatCountdown(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return null;
  const diffMs = target - Date.now();
  if (diffMs <= 0) return "即将重置";
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days} 天 ${remHours}h 后重置` : `${days} 天后重置`;
  }
  if (hours > 0) return `${hours}h ${remMins}m 后重置`;
  return `${Math.max(1, remMins)}m 后重置`;
}

export async function loadSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) return DEFAULT_SETTINGS;
  try {
    const raw = await bridge.getSetting(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!isTauriRuntime()) return;
  await bridge.setSetting(SETTINGS_KEY, JSON.stringify(settings));
}

export interface SaveAccountParams {
  id?: string;
  name: string;
  providerId: ProviderId;
  enabled: boolean;
  config: AccountConfig;
  /** 若传入非空字符串，则写入 Windows 凭据管理器 */
  secretValue?: string;
  existingSecretRef?: string | null;
  sortOrder?: number;
}

export async function saveAccountWithSecret(
  params: SaveAccountParams
): Promise<AccountRecord> {
  const id = params.id || `acc_${crypto.randomUUID().slice(0, 8)}`;
  let secretRef = params.existingSecretRef ?? null;

  if (params.secretValue && params.secretValue.trim().length > 0) {
    secretRef = `secret_${id}`;
    await bridge.secretSet(secretRef, params.secretValue.trim());
  }

  return bridge.upsertAccount({
    id,
    name: params.name.trim(),
    providerId: params.providerId,
    enabled: params.enabled,
    configJson: JSON.stringify(params.config),
    secretRef,
    sortOrder: params.sortOrder ?? 0,
  });
}

export async function removeAccountWithSecret(
  account: AccountRecord
): Promise<void> {
  if (account.secretRef) {
    try {
      await bridge.secretDelete(account.secretRef);
    } catch {
      // 忽略凭据不存在的异常
    }
  }
  await bridge.deleteAccount(account.id);
}

/** 为本机自动探测项生成固定 ID，避免多次点击导入产生重复卡片 */
export function makeProbeAccountId(seed: string): string {
  const safe = seed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return `acc_probe_${safe}`;
}

/** 找出同平台同配置（如之前误点多次导入产生）的重复账号 */
export function findDuplicateAccounts(accounts: AccountRecord[]): AccountRecord[] {
  const seen = new Set<string>();
  const duplicates: AccountRecord[] = [];
  for (const acc of accounts) {
    const cfg = parseAccountConfig(acc.configJson);
    let identity: string;
    if (acc.providerId === "claude_code") {
      const p = (cfg.customDir || "").trim().replace(/\//g, "\\").toLowerCase();
      identity = !p || p.endsWith("\\.claude\\projects") ? "default" : p;
    } else if (acc.providerId === "antigravity") {
      const p = (cfg.customDir || "").trim().replace(/\//g, "\\").toLowerCase();
      identity = !p || p.endsWith("\\antigravity\\brain") ? "default" : p;
    } else if (acc.providerId === "codex_cli") {
      const p = (cfg.customDir || "").trim().replace(/\//g, "\\").toLowerCase();
      identity = !p || p.endsWith("\\.codex\\sessions") ? "default" : p;
    } else if (acc.providerId === "qwen_cli") {
      const p = (cfg.customDir || "")
        .trim()
        .replace(/\//g, "\\")
        .replace(/\\+$/, "")
        .toLowerCase();
      identity =
        !p ||
        p === "~\\.qwen" ||
        p === "~\\.qwen\\usage" ||
        p.endsWith("\\.qwen") ||
        p.endsWith("\\.qwen\\usage")
          ? "default"
          : p;
    } else if (acc.providerId === "qwen_token_plan") {
      const p = (cfg.customDir || "")
        .trim()
        .replace(/\//g, "\\")
        .replace(/\\+$/, "")
        .toLowerCase();
      identity =
        !p ||
        p.endsWith("\\.bailian\\bin\\bl.exe") ||
        p.endsWith("\\bailian\\bl.exe") ||
        p.endsWith("\\npm\\bl.cmd")
          ? "default"
          : p;
    } else if (acc.providerId === "gemini_cli") {
      const p = (cfg.customDir || "").trim().replace(/\//g, "\\").toLowerCase();
      identity = !p || p.endsWith("\\.gemini") ? "default" : p;
    } else {
      identity = `${acc.name.trim()}|${(cfg.baseUrl || "").toLowerCase()}`;
    }
    const key = `${acc.providerId}|${identity}`;
    if (seen.has(key)) {
      duplicates.push(acc);
    } else {
      seen.add(key);
    }
  }
  return duplicates;
}

export async function deduplicateAccounts(
  accounts: AccountRecord[]
): Promise<number> {
  const dups = findDuplicateAccounts(accounts);
  for (const acc of dups) {
    await removeAccountWithSecret(acc);
  }
  if (dups.length > 0) {
    await bridge.notifyDataChanged();
  }
  return dups.length;
}

export async function refreshSingleAccount(
  account: AccountRecord,
  settings: AppSettings
): Promise<ParsedSnapshot> {
  const config = parseAccountConfig(account.configJson);
  try {
    const payload = await fetchAccountQuota(account, settings.proxyUrl);
    const record = await bridge.insertSnapshot({
      accountId: account.id,
      status: "ok",
      kind: payload.kind,
      payloadJson: JSON.stringify(payload),
      errorMessage: null,
    });
    await evaluateAndNotify(account, config, payload, settings);
    return { record, payload };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const record = await bridge.insertSnapshot({
      accountId: account.id,
      status: "error",
      kind: "balance",
      payloadJson: "{}",
      errorMessage: message,
    });
    return { record, payload: null };
  }
}

export function computeSummaryTotals(
  accounts: AccountRecord[],
  snapshots: Record<string, ParsedSnapshot>,
  settings: AppSettings,
  rates: ExchangeRatesCache
) {
  let totalConvertedBalance = 0;
  let balanceAccountCount = 0;
  let quotaAccountCount = 0;
  let errorCount = 0;

  for (const acc of accounts) {
    if (!acc.enabled) continue;
    const snap = snapshots[acc.id];
    if (!snap) continue;
    if (snap.record.status === "error") {
      errorCount += 1;
      continue;
    }
    if (snap.payload?.kind === "balance") {
      balanceAccountCount += 1;
      for (const cur of snap.payload.currencies) {
        totalConvertedBalance += convertCurrency(
          cur.totalBalance,
          cur.currency,
          settings.displayCurrency,
          rates
        );
      }
      if (snap.payload.currencies.length === 0) {
        totalConvertedBalance += convertCurrency(
          snap.payload.totalBalance,
          snap.payload.primaryCurrency,
          settings.displayCurrency,
          rates
        );
      }
    } else if (snap.payload?.kind === "quota") {
      quotaAccountCount += 1;
    }
  }

  return {
    totalConvertedBalance,
    balanceAccountCount,
    quotaAccountCount,
    errorCount,
    formattedTotal: formatMoney(totalConvertedBalance, settings.displayCurrency),
  };
}

export async function refreshAllAccounts(
  accounts: AccountRecord[],
  settings: AppSettings,
  rates: ExchangeRatesCache = FALLBACK_RATES
): Promise<Record<string, ParsedSnapshot>> {
  const enabled = accounts.filter((a) => a.enabled);
  const results = await Promise.all(
    enabled.map(async (acc) => [acc.id, await refreshSingleAccount(acc, settings)] as const)
  );
  const nextMap: Record<string, ParsedSnapshot> = {};
  for (const [id, snap] of results) {
    nextMap[id] = snap;
  }

  const summary = computeSummaryTotals(accounts, nextMap, settings, rates);
  const tooltip =
    enabled.length === 0
      ? "Metor - 尚未添加 AI 账号"
      : `Metor | 总余额约 ${summary.formattedTotal} (${enabled.length} 个监控项)`;
  await bridge.setTrayTooltip(tooltip);
  return nextMap;
}

export async function loadInitialBundle() {
  if (!isTauriRuntime()) {
    return {
      accounts: [] as AccountRecord[],
      snapshots: {} as Record<string, ParsedSnapshot>,
      settings: DEFAULT_SETTINGS,
      rates: FALLBACK_RATES,
    };
  }

  const [accounts, latestList, settings] = await Promise.all([
    bridge.listAccounts(),
    bridge.listLatestSnapshots(),
    loadSettings(),
  ]);

  const rates = await loadExchangeRates(settings.proxyUrl);
  const snapshots: Record<string, ParsedSnapshot> = {};
  for (const item of latestList) {
    snapshots[item.accountId] = parseSnapshot(item);
  }

  const summary = computeSummaryTotals(accounts, snapshots, settings, rates);
  await bridge.setTrayTooltip(
    accounts.length === 0
      ? "Metor - 点击打开 AI 额度仪表盘"
      : `Metor | 总余额约 ${summary.formattedTotal}`
  );

  return { accounts, snapshots, settings, rates };
}
