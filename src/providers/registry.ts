import type {
  AccountConfig,
  AccountRecord,
  ProviderId,
  SnapshotPayload,
} from "../types/quota";
import { antigravityProvider } from "./antigravity";
import { claudeCodeProvider } from "./claudeCode";
import { codexCliProvider } from "./codexCli";
import { customHttpProvider } from "./customHttp";
import { deepseekProvider } from "./deepseek";
import { geminiApiProvider } from "./geminiApi";
import { geminiCliProvider } from "./geminiCli";
import { moonshotProvider } from "./moonshot";
import { newApiProvider } from "./newApi";
import { openaiProvider } from "./openai";
import { openrouterProvider } from "./openrouter";
import { qwenCliProvider } from "./qwenCli";
import { qwenTokenPlanProvider } from "./qwenTokenPlan";
import { siliconflowProvider } from "./siliconflow";
import type { ProviderAdapter, ProviderMeta } from "./types";

const ADAPTERS: Record<ProviderId, ProviderAdapter> = {
  deepseek: deepseekProvider,
  siliconflow: siliconflowProvider,
  moonshot: moonshotProvider,
  openrouter: openrouterProvider,
  openai: openaiProvider,
  new_api: newApiProvider,
  custom_http: customHttpProvider,
  claude_code: claudeCodeProvider,
  antigravity: antigravityProvider,
  codex_cli: codexCliProvider,
  qwen_cli: qwenCliProvider,
  qwen_token_plan: qwenTokenPlanProvider,
  gemini_cli: geminiCliProvider,
  gemini_api: geminiApiProvider,
};

export const PROVIDER_LIST: ProviderMeta[] = Object.values(ADAPTERS).map(
  (a) => a.meta
);

export function getProvider(id: ProviderId): ProviderAdapter {
  const adapter = ADAPTERS[id];
  if (!adapter) {
    throw new Error(`未知的平台适配器: ${id}`);
  }
  return adapter;
}

export function parseAccountConfig(configJson: string): AccountConfig {
  try {
    return (JSON.parse(configJson) as AccountConfig) || {};
  } catch {
    return {};
  }
}

export async function fetchAccountQuota(
  account: AccountRecord,
  proxyUrl?: string,
  overrideSecret?: string | null
): Promise<SnapshotPayload> {
  const adapter = getProvider(account.providerId);
  const config = parseAccountConfig(account.configJson);

  // 若未显式传入测试明文密钥，则使用 {{SECRET:key}} 占位符让 Rust 从系统凭据库安全注入
  let secretToken: string | null = null;
  if (overrideSecret !== undefined) {
    secretToken = overrideSecret;
  } else if (account.secretRef) {
    secretToken = `{{SECRET:${account.secretRef}}}`;
  }

  return adapter.fetchQuota({
    account,
    config,
    secretToken,
    proxyUrl,
  });
}
