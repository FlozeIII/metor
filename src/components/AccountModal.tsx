import { CheckCircle2, Loader2, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import {
  fetchAccountQuota,
  getProvider,
  parseAccountConfig,
  PROVIDER_LIST,
} from "../providers/registry";
import { saveAccountWithSecret } from "../services/store";
import type {
  AccountConfig,
  AccountRecord,
  CurrencyCode,
  ProviderId,
} from "../types/quota";

interface AccountModalProps {
  initialAccount?: AccountRecord | null;
  proxyUrl?: string;
  isLight?: boolean;
  onClose: () => void;
  onSaved: (account: AccountRecord) => void;
}

export function AccountModal({
  initialAccount,
  proxyUrl,
  isLight = true,
  onClose,
  onSaved,
}: AccountModalProps) {
  const isEdit = Boolean(initialAccount);
  const initCfg = initialAccount
    ? parseAccountConfig(initialAccount.configJson)
    : {};

  const [providerId, setProviderId] = useState<ProviderId>(
    initialAccount?.providerId ?? "deepseek"
  );
  const meta = getProvider(providerId).meta;

  const [name, setName] = useState(initialAccount?.name ?? meta.shortName);
  const [enabled, setEnabled] = useState(initialAccount?.enabled ?? true);
  const [secretValue, setSecretValue] = useState("");
  const [baseUrl, setBaseUrl] = useState(
    initCfg.baseUrl ?? meta.defaultBaseUrl ?? ""
  );
  const [userId, setUserId] = useState(initCfg.userId ?? "");
  const [customDir, setCustomDir] = useState(initCfg.customDir ?? "");
  const [lowThreshold, setLowThreshold] = useState(
    initCfg.lowBalanceThreshold !== undefined
      ? String(initCfg.lowBalanceThreshold)
      : meta.defaultLowBalanceThreshold !== undefined
        ? String(meta.defaultLowBalanceThreshold)
        : ""
  );
  const [highPercent, setHighPercent] = useState(
    initCfg.highUsagePercentThreshold !== undefined
      ? String(initCfg.highUsagePercentThreshold)
      : meta.defaultHighUsagePercent !== undefined
        ? String(meta.defaultHighUsagePercent)
        : ""
  );
  const [windowBudgetUsd, setWindowBudgetUsd] = useState(
    initCfg.windowBudgetUsd !== undefined
      ? String(initCfg.windowBudgetUsd)
      : meta.defaultWindowBudgetUsd !== undefined
        ? String(meta.defaultWindowBudgetUsd)
        : ""
  );
  const [dailyLimit, setDailyLimit] = useState(
    initCfg.dailyRequestLimit !== undefined
      ? String(initCfg.dailyRequestLimit)
      : meta.defaultDailyRequestLimit !== undefined
        ? String(meta.defaultDailyRequestLimit)
        : ""
  );
  const [monthlyTokenLimitM, setMonthlyTokenLimitM] = useState(
    initCfg.monthlyTokenLimit !== undefined && initCfg.monthlyTokenLimit > 0
      ? String(initCfg.monthlyTokenLimit / 1_000_000)
      : ""
  );
  const [customJsonPath, setCustomJsonPath] = useState(
    initCfg.customJsonPath ?? "data.balance"
  );
  const [customCurrency, setCustomCurrency] = useState<CurrencyCode>(
    initCfg.customCurrency ?? "USD"
  );
  const [customAuthHeader, setCustomAuthHeader] = useState(
    initCfg.customAuthHeader ?? "Authorization"
  );
  const [customAuthPrefix, setCustomAuthPrefix] = useState(
    initCfg.customAuthPrefix ?? "Bearer "
  );
  const [note, setNote] = useState(initCfg.note ?? "");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const modalCls = isLight
    ? "border-slate-200 bg-white text-slate-800"
    : "border-slate-800 bg-slate-900 text-slate-100";
  const borderCls = isLight ? "border-slate-200/80" : "border-slate-800";
  const inputCls = isLight
    ? "border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15"
    : "border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500 focus:border-sky-500";
  const labelCls = isLight ? "text-slate-500" : "text-slate-400";
  const subCls = isLight ? "text-slate-400" : "text-slate-500";

  function handleProviderChange(nextId: ProviderId) {
    setProviderId(nextId);
    const nextMeta = getProvider(nextId).meta;
    if (!isEdit) {
      setName(nextMeta.shortName);
      setBaseUrl(nextMeta.defaultBaseUrl ?? "");
      setLowThreshold(
        nextMeta.defaultLowBalanceThreshold !== undefined
          ? String(nextMeta.defaultLowBalanceThreshold)
          : ""
      );
      setHighPercent(
        nextMeta.defaultHighUsagePercent !== undefined
          ? String(nextMeta.defaultHighUsagePercent)
          : ""
      );
      setWindowBudgetUsd(
        nextMeta.defaultWindowBudgetUsd !== undefined
          ? String(nextMeta.defaultWindowBudgetUsd)
          : ""
      );
      setDailyLimit(
        nextMeta.defaultDailyRequestLimit !== undefined
          ? String(nextMeta.defaultDailyRequestLimit)
          : ""
      );
      setMonthlyTokenLimitM("");
    }
    setTestResult(null);
    setErrorMsg(null);
  }

  function buildConfig(): AccountConfig {
    const cfg: AccountConfig = {};
    if (baseUrl.trim()) cfg.baseUrl = baseUrl.trim();
    if (userId.trim()) cfg.userId = userId.trim();
    if (customDir.trim()) cfg.customDir = customDir.trim();
    if (note.trim()) cfg.note = note.trim();
    if (lowThreshold.trim() !== "" && !Number.isNaN(Number(lowThreshold))) {
      cfg.lowBalanceThreshold = Number(lowThreshold);
    }
    if (highPercent.trim() !== "" && !Number.isNaN(Number(highPercent))) {
      cfg.highUsagePercentThreshold = Number(highPercent);
    }
    if (
      windowBudgetUsd.trim() !== "" &&
      !Number.isNaN(Number(windowBudgetUsd))
    ) {
      cfg.windowBudgetUsd = Number(windowBudgetUsd);
    }
    if (dailyLimit.trim() !== "" && !Number.isNaN(Number(dailyLimit))) {
      cfg.dailyRequestLimit = Number(dailyLimit);
    }
    if (providerId === "qwen_cli" && monthlyTokenLimitM.trim() !== "") {
      const limitM = Number(monthlyTokenLimitM);
      if (Number.isFinite(limitM) && limitM > 0 && limitM <= 10_000_000) {
        cfg.monthlyTokenLimit = Math.round(limitM * 1_000_000);
      }
    }
    if (meta.supportsCustomHttp) {
      if (customJsonPath.trim()) cfg.customJsonPath = customJsonPath.trim();
      cfg.customCurrency = customCurrency;
      if (customAuthHeader.trim())
        cfg.customAuthHeader = customAuthHeader.trim();
      cfg.customAuthPrefix = customAuthPrefix;
    }
    return cfg;
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    setErrorMsg(null);
    try {
      const cfg = buildConfig();
      const mockAccount: AccountRecord = {
        id: initialAccount?.id ?? "temp_test",
        name: name.trim() || meta.shortName,
        providerId,
        enabled: true,
        configJson: JSON.stringify(cfg),
        secretRef: initialAccount?.secretRef ?? null,
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
      };
      const override =
        secretValue.trim().length > 0 ? secretValue.trim() : undefined;
      const payload = await fetchAccountQuota(mockAccount, proxyUrl, override);
      setTestResult({
        ok: true,
        message: `连接成功：${payload.summaryText}${
          payload.detailText ? `（${payload.detailText}）` : ""
        }`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!name.trim()) {
      setErrorMsg("请填写账号展示名称");
      return;
    }
    if (
      meta.requiresSecret &&
      !secretValue.trim() &&
      !initialAccount?.secretRef
    ) {
      setErrorMsg(`请填写 ${meta.secretLabel || "密钥"}`);
      return;
    }
    setSaving(true);
    try {
      const saved = await saveAccountWithSecret({
        id: initialAccount?.id,
        name: name.trim(),
        providerId,
        enabled,
        config: buildConfig(),
        secretValue: secretValue.trim() || undefined,
        existingSecretRef: initialAccount?.secretRef ?? null,
        sortOrder: initialAccount?.sortOrder ?? 0,
      });
      onSaved(saved);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs ${
        isLight ? "bg-slate-900/25" : "bg-slate-950/80"
      }`}
    >
      <div
        className={`flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${modalCls}`}
      >
        <div
          className={`flex items-center justify-between border-b px-5 py-4 ${borderCls}`}
        >
          <h2 className="text-base font-semibold">
            {isEdit ? "编辑监控账号" : "添加 AI 额度监控"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-lg p-1 cursor-pointer ${
              isLight
                ? "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm"
        >
          {/* 平台选择 */}
          <div>
            <label className={`mb-1.5 block text-xs font-medium ${labelCls}`}>
              平台类型
            </label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PROVIDER_LIST.map((item) => {
                const active = item.id === providerId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isEdit}
                    onClick={() => handleProviderChange(item.id)}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer disabled:cursor-not-allowed ${
                      active
                        ? isLight
                          ? "border-sky-400 bg-sky-50 text-sky-700"
                          : "border-sky-500/70 bg-sky-500/15 text-sky-200"
                        : isLight
                          ? "border-slate-200 bg-slate-50/70 text-slate-700 hover:border-slate-300"
                          : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: item.accentColor }}
                    />
                    <span className="truncate font-medium">
                      {item.shortName}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className={`mt-2 text-xs leading-relaxed ${labelCls}`}>
              {meta.description}
            </p>
          </div>

          {/* 名称与备注 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                展示名称 *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：DeepSeek 个人号"
                className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
              />
            </div>
            <div>
              <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                备注（可选）
              </label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：主力编程 / 备用额度"
                className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
              />
            </div>
          </div>

          {/* 密钥输入 */}
          {(meta.requiresSecret || meta.supportsCustomHttp) && (
            <div>
              <label
                className={`mb-1 flex items-center justify-between text-xs font-medium ${labelCls}`}
              >
                <span>
                  {meta.secretLabel || "API Key"}
                  {isEdit && initialAccount?.secretRef
                    ? "（留空则保持原有密钥不变）"
                    : meta.requiresSecret
                      ? " *"
                      : ""}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  存入 Windows 凭据管理器
                </span>
              </label>
              <input
                type="password"
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
                placeholder={
                  isEdit && initialAccount?.secretRef
                    ? "已加密保存，如需更换请重新输入"
                    : meta.secretPlaceholder || "输入密钥"
                }
                className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
              />
              {meta.secretHelp && (
                <p className={`mt-1 text-xs ${subCls}`}>{meta.secretHelp}</p>
              )}
            </div>
          )}

          {/* 自定义 HTTP / JSON 解析配置 */}
          {meta.supportsCustomHttp && (
            <div
              className={`grid grid-cols-1 gap-3 rounded-xl border p-3 sm:grid-cols-2 ${
                isLight
                  ? "border-slate-200 bg-slate-50/70"
                  : "border-slate-800 bg-slate-950/50"
              }`}
            >
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  余额 JSON 路径 *
                </label>
                <input
                  type="text"
                  value={customJsonPath}
                  onChange={(e) => setCustomJsonPath(e.target.value)}
                  placeholder="例如 data.balance"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  返回币种
                </label>
                <select
                  value={customCurrency}
                  onChange={(e) =>
                    setCustomCurrency(e.target.value as CurrencyCode)
                  }
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                >
                  <option value="USD">美元 (USD $)</option>
                  <option value="CNY">人民币 (CNY ¥)</option>
                  <option value="EUR">欧元 (EUR €)</option>
                  <option value="JPY">日元 (JPY ¥)</option>
                </select>
              </div>
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  鉴权请求头名
                </label>
                <input
                  type="text"
                  value={customAuthHeader}
                  onChange={(e) => setCustomAuthHeader(e.target.value)}
                  placeholder="Authorization 或 x-api-key"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  密钥前缀（可留空）
                </label>
                <input
                  type="text"
                  value={customAuthPrefix}
                  onChange={(e) => setCustomAuthPrefix(e.target.value)}
                  placeholder="默认 Bearer （含空格）"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            </div>
          )}

          {/* 自定义 Base URL / User ID */}
          {meta.supportsBaseUrl && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div
                className={
                  meta.supportsUserId ? "sm:col-span-2" : "sm:col-span-3"
                }
              >
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  接口地址（Base URL）
                </label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={meta.defaultBaseUrl}
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
              {meta.supportsUserId && (
                <div>
                  <label
                    className={`mb-1 block text-xs font-medium ${labelCls}`}
                  >
                    User ID（可选）
                  </label>
                  <input
                    type="text"
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                    placeholder="如 1024"
                    className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                  />
                </div>
              )}
            </div>
          )}

          {/* 本机目录 / CLI 路径自定义 */}
          {meta.supportsCustomDir && (
            <div>
              <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                {providerId === "qwen_token_plan"
                  ? "自定义 bl CLI 路径（可选）"
                  : "本机配置 / 日志目录（可选）"}
              </label>
              <input
                type="text"
                value={customDir}
                onChange={(e) => setCustomDir(e.target.value)}
                placeholder={meta.customDirPlaceholder}
                className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
              />
            </div>
          )}

          {/* 阈值与参考上限 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {meta.category === "api_balance" && (
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  低余额提醒阈值（原币种）
                </label>
                <input
                  type="number"
                  step="any"
                  value={lowThreshold}
                  onChange={(e) => setLowThreshold(e.target.value)}
                  placeholder="例如 10"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            )}

            {providerId === "claude_code" && (
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  5 小时窗口参考预算（USD）
                </label>
                <input
                  type="number"
                  step="any"
                  value={windowBudgetUsd}
                  onChange={(e) => setWindowBudgetUsd(e.target.value)}
                  placeholder="Pro 约 15 / Max 约 60"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            )}

            {providerId === "gemini_cli" && (
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  每日请求参考上限（次）
                </label>
                <input
                  type="number"
                  value={dailyLimit}
                  onChange={(e) => setDailyLimit(e.target.value)}
                  placeholder="默认 1000"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            )}

            {providerId === "qwen_cli" && (
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  本月参考上限（百万 Token，可选）
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={monthlyTokenLimitM}
                  onChange={(e) => setMonthlyTokenLimitM(e.target.value)}
                  placeholder="留空只统计用量，填如 50 表示 50M"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            )}

            {(providerId === "claude_code" ||
              providerId === "gemini_cli" ||
              providerId === "qwen_cli" ||
              providerId === "qwen_token_plan") && (
              <div>
                <label className={`mb-1 block text-xs font-medium ${labelCls}`}>
                  高使用率提醒阈值（%）
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={highPercent}
                  onChange={(e) => setHighPercent(e.target.value)}
                  placeholder="例如 85"
                  className={`w-full rounded-xl border px-3 py-2 text-sm outline-none ${inputCls}`}
                />
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded accent-sky-600"
            />
            启用该账号的定时刷新与总览汇总
          </label>

          {testResult && (
            <div
              className={`rounded-xl border px-3 py-2.5 text-xs ${
                testResult.ok
                  ? isLight
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-emerald-500/40 bg-emerald-950/30 text-emerald-300"
                  : isLight
                    ? "border-rose-200 bg-rose-50 text-rose-700"
                    : "border-rose-500/40 bg-rose-950/30 text-rose-300"
              }`}
            >
              <div className="flex items-start gap-2">
                {testResult.ok && (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{testResult.message}</span>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                isLight
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-rose-500/40 bg-rose-950/30 text-rose-300"
              }`}
            >
              {errorMsg}
            </div>
          )}

          <div
            className={`flex items-center justify-between border-t pt-4 ${borderCls}`}
          >
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium disabled:opacity-50 cursor-pointer ${
                isLight
                  ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  : "border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700"
              }`}
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              测试连接
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className={`rounded-xl px-3.5 py-2 text-xs font-medium cursor-pointer ${
                  isLight
                    ? "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                }`}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存监控
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
