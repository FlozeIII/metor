import {
  Activity,
  BarChart3,
  FolderSearch,
  Gauge,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getProvider } from "../providers/registry";
import { bridge } from "../services/bridge";
import { computeSummaryTotals, formatRelativeTime } from "../services/store";
import type {
  AccountRecord,
  AppSettings,
  ExchangeRatesCache,
  ParsedSnapshot,
} from "../types/quota";
import { AccountModal } from "./AccountModal";
import { ProbeModal } from "./ProbeModal";
import { QuotaCard } from "./QuotaCard";
import { SettingsView } from "./SettingsView";
import { TrendChart } from "./TrendChart";

type NavTab = "overview" | "trends" | "settings";

interface MainViewProps {
  accounts: AccountRecord[];
  snapshots: Record<string, ParsedSnapshot>;
  settings: AppSettings;
  rates: ExchangeRatesCache;
  refreshingAll: boolean;
  refreshingIds: Set<string>;
  onRefreshAll: () => void;
  onRefreshOne: (acc: AccountRecord) => void;
  onAccountSaved: (acc: AccountRecord) => void;
  onAccountDeleted: (acc: AccountRecord) => void;
  onImported: () => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onRefreshRates: () => Promise<void>;
}

export function MainView({
  accounts,
  snapshots,
  settings,
  rates,
  refreshingAll,
  refreshingIds,
  onRefreshAll,
  onRefreshOne,
  onAccountSaved,
  onAccountDeleted,
  onImported,
  onSaveSettings,
  onRefreshRates,
}: MainViewProps) {
  const initialTabFromUrl = (() => {
    if (typeof window === "undefined") return "overview" as NavTab;
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "overview" || t === "trends" || t === "settings") return t;
    return "overview" as NavTab;
  })();

  const isLight = settings.widgetTheme !== "dark";
  const [tab, setTab] = useState<NavTab>(initialTabFromUrl);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountRecord | null>(
    null
  );
  const [showProbeModal, setShowProbeModal] = useState(false);
  const [chartAccountId, setChartAccountId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    bridge
      .onEventPayload<string>("metor://switch-tab", (nextTab) => {
        if (
          nextTab === "overview" ||
          nextTab === "trends" ||
          nextTab === "settings"
        ) {
          setTab(nextTab);
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => unlisten?.();
  }, []);

  function notify(msg: string) {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 2600);
  }

  function handleRefreshAllClick() {
    if (accounts.length === 0) {
      notify("还没有监控账号，请先点击「自动探测本机」或「添加账号」");
      return;
    }
    onRefreshAll();
    notify("正在刷新全部监控项...");
  }

  const summary = computeSummaryTotals(accounts, snapshots, settings, rates);
  const latestFetch = Object.values(snapshots)
    .map((s) => s.record.fetchedAt)
    .sort()
    .at(-1);

  const balanceAccounts = accounts.filter(
    (a) => getProvider(a.providerId).meta.category === "api_balance"
  );
  const toolAccounts = accounts.filter(
    (a) => getProvider(a.providerId).meta.category === "subscription_tool"
  );

  function handleDeleteClick(acc: AccountRecord) {
    if (window.confirm(`确定要移除「${acc.name}」及其本地历史快照吗？`)) {
      onAccountDeleted(acc);
    }
  }

  const rootBg = isLight
    ? "bg-[#f8fafc] text-slate-800"
    : "bg-slate-950 text-slate-100";
  const sidebarCls = isLight
    ? "border-slate-200/80 bg-[#f1f5f9]/85"
    : "border-slate-800/90 bg-slate-900/55";
  const borderCls = isLight ? "border-slate-200/80" : "border-slate-800/80";
  const cardCls = isLight
    ? "border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
    : "border-slate-800 bg-slate-900/65";
  const secondaryBtnCls = isLight
    ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800";
  const subText = isLight ? "text-slate-500" : "text-slate-400";

  const navBtnClass = (active: boolean) =>
    active
      ? isLight
        ? "bg-sky-500/12 text-sky-700 font-semibold"
        : "bg-sky-500/15 text-sky-300 font-semibold"
      : isLight
        ? "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
        : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100";

  return (
    <div className={`flex h-screen overflow-hidden ${rootBg}`}>
      {/* 左侧导航栏（macOS 系统设置质感） */}
      <aside className={`flex w-52 shrink-0 flex-col border-r ${sidebarCls}`}>
        <div className={`flex items-center gap-2.5 border-b px-4 py-4 ${borderCls}`}>
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-500 text-white shadow-sm">
            <Gauge className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight">Metor</h1>
            <p className={`text-[11px] ${subText}`}>AI 额度仪表盘</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          <button
            type="button"
            onClick={() => setTab("overview")}
            className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition-colors cursor-pointer ${navBtnClass(
              tab === "overview"
            )}`}
          >
            <Wallet className="h-4 w-4" />
            额度总览
          </button>

          <button
            type="button"
            onClick={() => setTab("trends")}
            className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition-colors cursor-pointer ${navBtnClass(
              tab === "trends"
            )}`}
          >
            <BarChart3 className="h-4 w-4" />
            消耗趋势
          </button>

          <button
            type="button"
            onClick={() => setTab("settings")}
            className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition-colors cursor-pointer ${navBtnClass(
              tab === "settings"
            )}`}
          >
            <Settings className="h-4 w-4" />
            全局设置
          </button>
        </nav>

        <div className={`border-t p-3.5 text-[11px] ${borderCls} ${subText}`}>
          <div
            className={`flex items-center gap-1.5 font-medium ${
              isLight ? "text-emerald-600" : "text-emerald-400"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>纯本地 · 凭据加密存储</span>
          </div>
          <p className="mt-1">关闭此窗口不影响桌面悬浮组件</p>
        </div>
      </aside>

      {/* 右侧主内容区 */}
      <main className="flex flex-1 flex-col overflow-hidden">
        <header
          className={`flex items-center justify-between border-b px-6 py-4 ${borderCls} ${
            isLight ? "bg-white/75 backdrop-blur-md" : "bg-slate-950/80"
          }`}
        >
          <div>
            <h2 className="text-base font-semibold">
              {tab === "overview"
                ? "AI 额度总览"
                : tab === "trends"
                  ? "历史消耗与余额趋势"
                  : "全局设置"}
            </h2>
            <p className={`mt-0.5 text-xs ${subText}`}>
              上次更新：{formatRelativeTime(latestFetch)} · 汇率基准 1 USD ≈{" "}
              {rates.rates.CNY?.toFixed(2)} CNY
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowProbeModal(true)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${secondaryBtnCls}`}
            >
              <FolderSearch className="h-3.5 w-3.5 text-sky-500" />
              自动探测本机
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setShowAddModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-sky-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              添加账号
            </button>
            <button
              type="button"
              onClick={handleRefreshAllClick}
              disabled={refreshingAll}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 cursor-pointer ${secondaryBtnCls}`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin text-sky-500" : ""}`}
              />
              刷新全部
            </button>
          </div>
        </header>

        {toastMsg && (
          <div
            className={`mx-6 mt-3 rounded-xl border px-3.5 py-2 text-xs ${
              isLight
                ? "border-sky-200 bg-sky-50 text-sky-700"
                : "border-sky-500/35 bg-sky-950/50 text-sky-200"
            }`}
          >
            {toastMsg}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === "overview" && (
            <div className="space-y-6">
              {/* 顶部指标卡 */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className={`rounded-2xl border p-4 ${cardCls}`}>
                  <p className={`text-xs ${subText}`}>
                    API 统一折算总余额（{settings.displayCurrency}）
                  </p>
                  <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">
                    {summary.formattedTotal}
                  </p>
                  <p className={`mt-1 text-xs ${subText}`}>
                    来自 {summary.balanceAccountCount} 个余额型平台自动汇率汇总
                  </p>
                </div>

                <div className={`rounded-2xl border p-4 ${cardCls}`}>
                  <p className={`text-xs ${subText}`}>编程工具 / 订阅配额监控</p>
                  <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-sky-600 dark:text-sky-400">
                    {toolAccounts.length}
                  </p>
                  <p className={`mt-1 text-xs ${subText}`}>
                    支持 Claude Code、Antigravity、Codex、Qwen 与 Gemini
                  </p>
                </div>

                <div className={`rounded-2xl border p-4 ${cardCls}`}>
                  <p className={`text-xs ${subText}`}>健康状态</p>
                  <div className="mt-2 flex items-center gap-2">
                    <Activity
                      className={`h-6 w-6 ${
                        summary.errorCount > 0
                          ? "text-rose-500"
                          : "text-emerald-500"
                      }`}
                    />
                    <span className="text-2xl font-semibold tracking-tight">
                      {summary.errorCount > 0
                        ? `${summary.errorCount} 项异常`
                        : "运行正常"}
                    </span>
                  </div>
                  <p className={`mt-1 text-xs ${subText}`}>
                    共配置 {accounts.length} 个监控项
                  </p>
                </div>
              </div>

              {accounts.length === 0 ? (
                <div
                  className={`flex flex-col items-center justify-center rounded-2xl border border-dashed py-16 text-center ${
                    isLight
                      ? "border-slate-300 bg-white/60"
                      : "border-slate-800 bg-slate-900/30"
                  }`}
                >
                  <Gauge className={`h-11 w-11 ${subText}`} />
                  <h3 className="mt-4 text-base font-semibold">欢迎使用 Metor</h3>
                  <p className={`mt-1.5 max-w-md text-xs leading-relaxed ${subText}`}>
                    集中查看 DeepSeek、硅基流动、Kimi、OpenRouter、中转站、Claude Code、Antigravity、Codex 与 Gemini 的额度与消耗。
                  </p>
                  <div className="mt-5 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowProbeModal(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                    >
                      <FolderSearch className="h-4 w-4" />
                      自动探测本机配置
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccount(null);
                        setShowAddModal(true);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-medium cursor-pointer ${secondaryBtnCls}`}
                    >
                      <Plus className="h-4 w-4" />
                      手动添加账号
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {balanceAccounts.length > 0 && (
                    <section>
                      <h3 className={`mb-3 text-xs font-semibold ${subText}`}>
                        API 计费平台与中转站
                      </h3>
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        {balanceAccounts.map((acc) => (
                          <QuotaCard
                            key={acc.id}
                            account={acc}
                            snapshot={snapshots[acc.id]}
                            settings={settings}
                            rates={rates}
                            refreshing={refreshingIds.has(acc.id)}
                            onRefresh={() => onRefreshOne(acc)}
                            onEdit={() => {
                              setEditingAccount(acc);
                              setShowAddModal(true);
                            }}
                            onDelete={() => handleDeleteClick(acc)}
                            onSelectForChart={() => {
                              setChartAccountId(acc.id);
                              setTab("trends");
                            }}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {toolAccounts.length > 0 && (
                    <section>
                      <h3 className={`mb-3 text-xs font-semibold ${subText}`}>
                        AI 编程工具与订阅配额
                      </h3>
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        {toolAccounts.map((acc) => (
                          <QuotaCard
                            key={acc.id}
                            account={acc}
                            snapshot={snapshots[acc.id]}
                            settings={settings}
                            rates={rates}
                            refreshing={refreshingIds.has(acc.id)}
                            onRefresh={() => onRefreshOne(acc)}
                            onEdit={() => {
                              setEditingAccount(acc);
                              setShowAddModal(true);
                            }}
                            onDelete={() => handleDeleteClick(acc)}
                            onSelectForChart={() => {
                              setChartAccountId(acc.id);
                              setTab("trends");
                            }}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "trends" && (
            <TrendChart
              accounts={accounts}
              snapshots={snapshots}
              selectedAccountId={chartAccountId}
              onSelectAccount={setChartAccountId}
              isLight={isLight}
            />
          )}

          {tab === "settings" && (
            <SettingsView
              accounts={accounts}
              snapshots={snapshots}
              settings={settings}
              rates={rates}
              onSaveSettings={onSaveSettings}
              onRefreshRates={onRefreshRates}
            />
          )}
        </div>
      </main>

      {showAddModal && (
        <AccountModal
          initialAccount={editingAccount}
          proxyUrl={settings.proxyUrl}
          isLight={isLight}
          onClose={() => setShowAddModal(false)}
          onSaved={(saved) => {
            setShowAddModal(false);
            onAccountSaved(saved);
          }}
        />
      )}

      {showProbeModal && (
        <ProbeModal
          isLight={isLight}
          onClose={() => setShowProbeModal(false)}
          onImported={(count) => {
            setShowProbeModal(false);
            if (count > 0) onImported();
          }}
        />
      )}
    </div>
  );
}
