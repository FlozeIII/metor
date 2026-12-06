import type {
  AccountConfig,
  AccountRecord,
  ProviderCategory,
  ProviderId,
  SnapshotPayload,
} from "../types/quota";

export interface ProviderFetchContext {
  account: AccountRecord;
  config: AccountConfig;
  /** Rust 凭据占位符或测试连接时传入的临时明文密钥 */
  secretToken: string | null;
  proxyUrl?: string;
}

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  shortName: string;
  category: ProviderCategory;
  accentColor: string;
  description: string;
  requiresSecret: boolean;
  secretLabel?: string;
  secretPlaceholder?: string;
  secretHelp?: string;
  supportsBaseUrl?: boolean;
  defaultBaseUrl?: string;
  supportsUserId?: boolean;
  supportsCustomDir?: boolean;
  customDirPlaceholder?: string;
  supportsCustomHttp?: boolean;
  defaultLowBalanceThreshold?: number;
  defaultHighUsagePercent?: number;
  defaultWindowBudgetUsd?: number;
  defaultDailyRequestLimit?: number;
}

export interface ProviderAdapter {
  meta: ProviderMeta;
  fetchQuota(ctx: ProviderFetchContext): Promise<SnapshotPayload>;
}
