import {
  Bell,
  CheckCircle2,
  Globe,
  Loader2,
  Power,
  RefreshCw,
  Save,
  Send,
} from "lucide-react";
import { useEffect, useState } from "react";
import { sendTestWebhook } from "../services/alerts";
import { bridge } from "../services/bridge";
import type {
  AppSettings,
  CurrencyCode,
  ExchangeRatesCache,
} from "../types/quota";

interface SettingsViewProps {
  settings: AppSettings;
  rates: ExchangeRatesCache;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onRefreshRates: () => Promise<void>;
}

function ToggleSwitch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
        checked ? "bg-sky-600" : "bg-slate-300 dark:bg-slate-700"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? "translate-x-4.5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export function SettingsView({
  settings,
  rates,
  onSaveSettings,
  onRefreshRates,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedTip, setSavedTip] = useState(false);
  const [refreshingRates, setRefreshingRates] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookMsg, setWebhookMsg] = useState<string | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartMsg, setAutostartMsg] = useState<string | null>(null);

  // 同步外部从悬浮窗切换主题等变更
  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    bridge
      .getAutostartEnabled()
      .then((v) => setAutostart(v))
      .catch(() => {});
  }, []);

  const isLight = draft.widgetTheme !== "dark";
  const sectionCls = isLight
    ? "border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
    : "border-slate-800 bg-slate-900/70";
  const innerRowCls = isLight
    ? "border-slate-200/70 bg-slate-50/80 text-slate-600"
    : "border-slate-800 bg-slate-950/60 text-slate-300";
  const inputCls = isLight
    ? "border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15"
    : "border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500 focus:border-sky-500";
  const labelCls = isLight ? "text-slate-500" : "text-slate-400";
  const subCls = isLight ? "text-slate-400" : "text-slate-500";

  async function handleToggleAutostart(next: boolean) {
    setAutostartBusy(true);
    setAutostartMsg(null);
    try {
      const result = await bridge.setAutostartEnabled(next);
      setAutostart(result);
      setAutostartMsg(
        result
          ? "已开启 Windows 开机自动启动"
          : "已关闭开机自动启动"
      );
    } catch (err) {
      setAutostartMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAutostartBusy(false);
    }
  }

  async function handleThemeChange(nextTheme: "light" | "dark") {
    const next = { ...draft, widgetTheme: nextTheme };
    setDraft(next);
    // 切换主题立即生效并同步到悬浮窗
    await onSaveSettings(next);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedTip(false);
    try {
      await onSaveSettings(draft);
      setSavedTip(true);
      setTimeout(() => setSavedTip(false), 2500);
    } finally {
      setSaving(false);
    }
  }

  async function handleRefreshRatesClick() {
    setRefreshingRates(true);
    try {
      await onRefreshRates();
    } finally {
      setRefreshingRates(false);
    }
  }

  async function handleTestWebhook() {
    setTestingWebhook(true);
    setWebhookMsg(null);
    try {
      await sendTestWebhook(draft);
      setWebhookMsg("测试消息已发出，请检查目标群/频道是否收到");
    } catch (err) {
      setWebhookMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingWebhook(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="max-w-2xl space-y-5">
      {/* 通用与外观 */}
      <section className={`rounded-2xl border p-5 space-y-4 ${sectionCls}`}>
        <h3 className="text-sm font-semibold">通用与外观</h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className={`mb-1.5 block text-xs ${labelCls}`}>
              默认汇总币种
            </label>
            <select
              value={draft.displayCurrency}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  displayCurrency: e.target.value as CurrencyCode,
                })
              }
              className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
            >
              <option value="CNY">人民币 (CNY ¥)</option>
              <option value="USD">美元 (USD $)</option>
              <option value="EUR">欧元 (EUR €)</option>
              <option value="JPY">日元 (JPY ¥)</option>
            </select>
          </div>

          <div>
            <label className={`mb-1.5 block text-xs ${labelCls}`}>
              后台自动刷新
            </label>
            <select
              value={draft.pollIntervalMinutes}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  pollIntervalMinutes: Number(e.target.value),
                })
              }
              className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
            >
              <option value={0}>仅手动刷新</option>
              <option value={5}>每 5 分钟</option>
              <option value={15}>每 15 分钟（推荐）</option>
              <option value={30}>每 30 分钟</option>
              <option value={60}>每 60 分钟</option>
            </select>
          </div>

          <div>
            <label className={`mb-1.5 block text-xs ${labelCls}`}>
              界面主题
            </label>
            <select
              value={draft.widgetTheme}
              onChange={(e) =>
                void handleThemeChange(e.target.value as "light" | "dark")
              }
              className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
            >
              <option value="light">浅色晴空玻璃</option>
              <option value="dark">深色夜幕玻璃</option>
            </select>
          </div>
        </div>

        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${innerRowCls}`}
        >
          <span>
            当前参考汇率：1 USD ≈ {rates.rates.CNY?.toFixed(3)} CNY（
            {rates.source === "live" ? "在线更新" : "离线默认"}）
          </span>
          <button
            type="button"
            onClick={handleRefreshRatesClick}
            disabled={refreshingRates}
            className="inline-flex items-center gap-1 font-medium text-sky-600 hover:text-sky-500 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshingRates ? "animate-spin" : ""}`}
            />
            刷新汇率
          </button>
        </div>

        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 ${innerRowCls}`}
        >
          <div className="flex items-center gap-2.5 text-xs">
            <Power className="h-4 w-4 shrink-0 text-sky-600" />
            <div>
              <p className="font-medium">Windows 开机自动启动</p>
              <p className={`mt-0.5 text-[11px] ${subCls}`}>
                {autostartMsg || "开机后自动静默运行并停靠在顶栏下方，无需打开终端"}
              </p>
            </div>
          </div>
          <ToggleSwitch
            checked={autostart}
            disabled={autostartBusy}
            onChange={(next) => void handleToggleAutostart(next)}
          />
        </div>
      </section>

      {/* 网络代理 */}
      <section className={`rounded-2xl border p-5 space-y-3 ${sectionCls}`}>
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-sky-600" />
          <h3 className="text-sm font-semibold">网络代理（可选）</h3>
        </div>
        <div>
          <label className={`mb-1.5 block text-xs ${labelCls}`}>
            HTTP / SOCKS5 代理地址
          </label>
          <input
            type="text"
            value={draft.proxyUrl}
            onChange={(e) => setDraft({ ...draft, proxyUrl: e.target.value })}
            placeholder="留空直连，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
            className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
          />
          <p className={`mt-1.5 text-xs ${subCls}`}>
            用于访问 OpenRouter、OpenAI、Google AI Studio 等需要代理的接口。
          </p>
        </div>
      </section>

      {/* 告警与 Webhook */}
      <section className={`rounded-2xl border p-5 space-y-4 ${sectionCls}`}>
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-sky-600" />
          <h3 className="text-sm font-semibold">低余额与配额提醒</h3>
        </div>

        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${innerRowCls}`}
        >
          <span>开启 Windows 桌面弹窗通知（同一账号 2 小时内不重复打扰）</span>
          <ToggleSwitch
            checked={draft.enableDesktopAlerts}
            onChange={(next) =>
              setDraft({ ...draft, enableDesktopAlerts: next })
            }
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className={`mb-1.5 block text-xs ${labelCls}`}>
              Webhook 格式
            </label>
            <select
              value={draft.webhookType}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhookType: e.target.value as AppSettings["webhookType"],
                })
              }
              className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
            >
              <option value="generic">通用 JSON</option>
              <option value="feishu">飞书机器人</option>
              <option value="dingtalk">钉钉机器人</option>
              <option value="discord">Discord Webhook</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={`mb-1.5 block text-xs ${labelCls}`}>
              Webhook 地址（可选）
            </label>
            <input
              type="text"
              value={draft.webhookUrl}
              onChange={(e) =>
                setDraft({ ...draft, webhookUrl: e.target.value })
              }
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              className={`w-full rounded-xl border px-3 py-2 text-sm outline-none transition ${inputCls}`}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleTestWebhook}
            disabled={testingWebhook || !draft.webhookUrl.trim()}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:opacity-40 cursor-pointer ${
              isLight
                ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                : "border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700"
            }`}
          >
            {testingWebhook ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            发送测试推送
          </button>
          {webhookMsg && (
            <span className="text-xs text-sky-600">{webhookMsg}</span>
          )}
        </div>
      </section>

      <div className="flex items-center gap-3 pb-4">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2.5 text-xs font-medium text-white shadow-xs hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          保存设置
        </button>
        {savedTip && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
            <CheckCircle2 className="h-4 w-4" />
            设置已保存
          </span>
        )}
      </div>
    </form>
  );
}
