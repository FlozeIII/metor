import {
  AlertTriangle,
  Clock,
  FolderSearch,
  GripVertical,
  KeyRound,
  LayoutPanelTop,
  Loader2,
  Monitor,
  Moon,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getProvider, parseAccountConfig } from "../providers/registry";
import { bridge } from "../services/bridge";
import { convertCurrency, formatMoney } from "../services/exchangeRate";
import {
  computeSummaryTotals,
  deduplicateAccounts,
  findDuplicateAccounts,
  formatCountdown,
  formatRelativeTime,
  makeProbeAccountId,
  saveAccountWithSecret,
} from "../services/store";
import type {
  AccountRecord,
  AppSettings,
  ExchangeRatesCache,
  LocalProbeResult,
  ParsedSnapshot,
} from "../types/quota";

type WidgetMode =
  | "desktop"
  | "topbar_collapsed"
  | "topbar_expanded"
  | "pearui_hidden"
  | "pearui_expanded";

interface WidgetViewProps {
  accounts: AccountRecord[];
  snapshots: Record<string, ParsedSnapshot>;
  settings: AppSettings;
  rates: ExchangeRatesCache;
  refreshingAll: boolean;
  refreshingIds: Set<string>;
  onRefreshAll: () => Promise<void>;
  onRefreshOne: (acc: AccountRecord) => Promise<void>;
  onImported: () => Promise<void>;
  onSaveSettings: (next: AppSettings) => Promise<void>;
}

export function WidgetView({
  accounts,
  snapshots,
  settings,
  rates,
  refreshingAll,
  refreshingIds,
  onRefreshAll,
  onRefreshOne,
  onImported,
  onSaveSettings,
}: WidgetViewProps) {
  const [mode, setMode] = useState<WidgetMode>("topbar_collapsed");
  const [pinned, setPinned] = useState(false);
  const [toast, setToast] = useState<{
    kind: "info" | "ok" | "err";
    text: string;
  } | null>(null);

  const [probing, setProbing] = useState(false);
  const [probeData, setProbeData] = useState<LocalProbeResult | null>(null);
  const [showProbeInline, setShowProbeInline] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);

  const isLight = settings.widgetTheme !== "dark";
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const duplicateList = findDuplicateAccounts(accounts);
  const summary = computeSummaryTotals(accounts, snapshots, settings, rates);
  const latestFetch = Object.values(snapshots)
    .map((s) => s.record.fetchedAt)
    .sort()
    .at(-1);

  // 初始化同步 Rust 侧实际模式，并监听失焦自动收起等状态广播
  useEffect(() => {
    bridge
      .getWidgetMode()
      .then((m) => setMode(m))
      .catch(() => {});

    let unlisten: (() => void) | undefined;
    bridge
      .onEventPayload<string>("metor://mode-changed", (m) => {
        if (
          m === "desktop" ||
          m === "topbar_collapsed" ||
          m === "topbar_expanded" ||
          m === "pearui_hidden" ||
          m === "pearui_expanded"
        ) {
          setMode(m);
        }
      })
      .then((fn) => {
        unlisten = fn;
      });

    return () => unlisten?.();
  }, []);

  // 同步 Windows 11 原生 DWM Acrylic 明暗材质
  useEffect(() => {
    void bridge.setWidgetBackdropTheme(!isLight);
  }, [isLight]);

  // 顶栏展开态（独立胶囊或 PearUI 融合下拉）按 Esc 快捷收起
  useEffect(() => {
    if (mode !== "topbar_expanded" && mode !== "pearui_expanded") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void switchMode(
          mode === "pearui_expanded" ? "pearui_hidden" : "topbar_collapsed"
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode]);

  function showToast(kind: "info" | "ok" | "err", text: string) {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 2600);
  }

  async function runAutoProbe() {
    setProbing(true);
    try {
      const res = await bridge.probeLocalEnvironment();
      setProbeData(res);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  }

  useEffect(() => {
    if (accounts.length === 0) {
      void runAutoProbe();
    }
  }, [accounts.length]);

  async function switchMode(next: WidgetMode) {
    try {
      await bridge.setWidgetMode(next);
      setMode(next);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  async function handleOpenManager(tab: "overview" | "trends" | "settings") {
    try {
      await bridge.openManagerWindow(tab);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  async function togglePinned() {
    const next = !pinned;
    try {
      await bridge.setWidgetPinned(next);
      setPinned(next);
      showToast("info", next ? "已始终置顶" : "已取消置顶");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleTheme() {
    const nextTheme = isLight ? "dark" : "light";
    try {
      await onSaveSettings({ ...settings, widgetTheme: nextTheme });
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  async function handleQuickRefresh() {
    if (accounts.length === 0) {
      await runAutoProbe();
      showToast("info", "已重新扫描本机配置");
      return;
    }
    try {
      await onRefreshAll();
      showToast("ok", "额度已刷新");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  async function handleQuickImportSecret(
    item: LocalProbeResult["envVars"][number]
  ) {
    setImportingKey(item.importSourceId);
    try {
      const id = makeProbeAccountId(item.importSourceId);
      const secretRef = `secret_${id}`;
      const ok = await bridge.importDetectedSecret(
        item.importSourceId,
        secretRef
      );
      if (!ok) {
        showToast("err", "未能读取该密钥，请重试或手动添加");
        return;
      }
      await bridge.upsertAccount({
        id,
        name: item.label.split("（")[0],
        providerId: item.suggestedProvider,
        enabled: true,
        configJson: JSON.stringify({
          baseUrl: item.baseUrl || undefined,
          lowBalanceThreshold: item.suggestedProvider === "deepseek" ? 10 : 5,
          note: item.sourceNote,
        }),
        secretRef,
        sortOrder: accounts.length,
      });
      await bridge.notifyDataChanged();
      await onImported();
      setShowProbeInline(false);
      showToast("ok", `已接入 ${item.label.split("（")[0]}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    } finally {
      setImportingKey(null);
    }
  }

  async function handleQuickImportTool(
    tool: LocalProbeResult["localTools"][number]
  ) {
    setImportingKey(tool.toolId);
    try {
      await saveAccountWithSecret({
        id: makeProbeAccountId(tool.toolId),
        name: tool.label.replace("本地用量", "").replace("本地追踪", "").trim(),
        providerId: tool.suggestedProvider,
        enabled: true,
        config: {
          customDir: tool.path,
          highUsagePercentThreshold: 85,
          windowBudgetUsd:
            tool.suggestedProvider === "claude_code" ? 15 : undefined,
          dailyRequestLimit:
            tool.suggestedProvider === "gemini_cli" ? 1000 : undefined,
          note: tool.detail,
        },
        sortOrder: accounts.length,
      });
      await bridge.notifyDataChanged();
      await onImported();
      setShowProbeInline(false);
      showToast("ok", `已接入 ${tool.label}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    } finally {
      setImportingKey(null);
    }
  }

  async function handleDeduplicate() {
    try {
      const removed = await deduplicateAccounts(accounts);
      await onImported();
      showToast("ok", `已清理 ${removed} 个重复项`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  }

  const stopDrag = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  const surfaceClass = isLight
    ? "bg-[#f5f6f8]/74 ring-1 ring-inset ring-white/80 text-[#1d1d1f]"
    : "bg-[#1c1c1e]/76 ring-1 ring-inset ring-white/12 text-[#f5f5f7]";
  const groupCardClass = isLight
    ? "rounded-[12px] bg-white/65 ring-1 ring-black/[0.045] shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
    : "rounded-[12px] bg-white/[0.065] ring-1 ring-white/[0.08]";
  const dividerClass = isLight ? "border-black/[0.06]" : "border-white/[0.08]";
  const divideColorClass = isLight
    ? "divide-black/[0.055]"
    : "divide-white/[0.075]";
  const rowHoverClass = isLight
    ? "hover:bg-black/[0.035]"
    : "hover:bg-white/[0.06]";
  const subTextClass = isLight ? "text-black/52" : "text-white/55";
  const mutedTextClass = isLight ? "text-black/38" : "text-white/40";
  const circleBtnClass = isLight
    ? "bg-black/[0.045] text-black/65 hover:bg-black/[0.09] hover:text-black"
    : "bg-white/[0.09] text-white/75 hover:bg-white/[0.16] hover:text-white";
  const trackBgClass = isLight ? "bg-black/[0.08]" : "bg-white/[0.12]";

  const pillLabel =
    summary.balanceAccountCount > 0
      ? summary.formattedTotal
      : enabledAccounts.length > 0
        ? `AI · ${enabledAccounts.length}`
        : "Metor";

  // PearUI 原生融合隐藏态：窗口由 Rust 隐藏，此处不渲染任何可见元素
  if (mode === "pearui_hidden") {
    return <div className="h-screen w-screen bg-transparent" />;
  }

  // 形态 A：独立悬浮小胶囊（锁死精确像素尺寸，杜绝窗口缩放竞态时被拉伸变形）
  if (mode === "topbar_collapsed") {
    return (
      <div className="flex h-screen w-screen items-start justify-center bg-transparent pt-0.5 select-none">
        <div
          className={`group flex h-[28px] w-[120px] items-center justify-between rounded-full border px-2 backdrop-blur-xl transition-colors ${
            isLight
              ? "border-slate-300/70 bg-white/88 ring-1 ring-inset ring-white/80 text-slate-800 hover:bg-white/95"
              : "border-white/20 bg-slate-900/86 text-slate-100 hover:bg-slate-900/95"
          }`}
        >
          {/* 极小拖拽把手：按住可微调在 PearUI 顶栏中的水平位置 */}
          <div
            data-tauri-drag-region
            title="按住微调顶栏位置"
            className="flex h-full cursor-grab items-center px-0.5 opacity-45 transition-opacity group-hover:opacity-90 active:cursor-grabbing"
          >
            <GripVertical className="h-3 w-3 pointer-events-none" />
          </div>

          {/* 点击主体即刻在正下方浮出完整面板 */}
          <button
            type="button"
            onMouseDown={stopDrag}
            onClick={() => void switchMode("topbar_expanded")}
            title="点击展开 AI 额度面板"
            className="flex min-w-0 flex-1 items-center justify-center gap-1.5 py-0.5 text-xs font-medium tabular-nums cursor-pointer"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                summary.errorCount > 0
                  ? "bg-rose-500"
                  : enabledAccounts.length > 0
                    ? "bg-sky-500"
                    : "bg-slate-400"
              }`}
            />
            <span className="truncate">{pillLabel}</span>
          </button>
        </div>
      </div>
    );
  }

  // 形态 B：展开面板（可能是「顶栏下拉态」「PearUI 下拉态」或「桌面常驻卡片态」）
  const isTopbarDropdown =
    mode === "topbar_expanded" || mode === "pearui_expanded";
  const collapseTarget: WidgetMode =
    mode === "pearui_expanded" || settings.pearuiEnabled
      ? "pearui_hidden"
      : "topbar_collapsed";
  const detectedCount =
    (probeData?.envVars.length ?? 0) + (probeData?.localTools.length ?? 0);
  const showingProbe = enabledAccounts.length === 0 || showProbeInline;

  return (
    <div className="flex h-screen w-screen flex-col bg-transparent select-none">
      <div
        className={`flex h-full w-full flex-col overflow-hidden ${
          isTopbarDropdown ? "rounded-[12px]" : "rounded-[14px]"
        } backdrop-blur-2xl ${surfaceClass}`}
      >
        {/* PearUI / macOS 控制中心风格顶栏：克制、圆润、低视觉噪音 */}
        <div
          className={`flex items-center justify-between border-b px-3.5 py-2.5 ${dividerClass}`}
        >
          <div
            data-tauri-drag-region
            className="flex min-w-0 flex-1 cursor-grab items-center gap-2 active:cursor-grabbing"
            title="按住拖动位置"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full pointer-events-none ${
                summary.errorCount > 0
                  ? "bg-[#ff3b30]"
                  : enabledAccounts.length > 0
                    ? "bg-[#34c759]"
                    : "bg-black/25 dark:bg-white/30"
              }`}
            />
            <span className="text-[13px] font-semibold tracking-[-0.01em] pointer-events-none">
              Metor
            </span>
            {summary.balanceAccountCount > 0 && (
              <span
                className={`rounded-full px-2 py-0.5 text-[13px] font-semibold tabular-nums tracking-tight pointer-events-none ${
                  isLight
                    ? "bg-black/[0.05] text-[#1d1d1f]"
                    : "bg-white/[0.1] text-[#f5f5f7]"
                }`}
              >
                {summary.formattedTotal}
              </span>
            )}
          </div>

          <div
            className="flex shrink-0 items-center gap-1.5"
            onMouseDown={stopDrag}
          >
            <button
              type="button"
              onClick={() => void handleQuickRefresh()}
              disabled={refreshingAll}
              title="刷新全部"
              className={`flex h-[26px] w-[26px] items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${circleBtnClass}`}
            >
              <RefreshCw
                className={`h-3 w-3 ${refreshingAll ? "animate-spin text-[#007aff]" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={() => void toggleTheme()}
              title={isLight ? "切换为深色毛玻璃" : "切换为浅色毛玻璃"}
              className={`flex h-[26px] w-[26px] items-center justify-center rounded-full transition-colors cursor-pointer ${circleBtnClass}`}
            >
              {isLight ? (
                <Moon className="h-3 w-3" />
              ) : (
                <Sun className="h-3 w-3" />
              )}
            </button>
            {!isTopbarDropdown && (
              <button
                type="button"
                onClick={() => void togglePinned()}
                title={
                  pinned
                    ? "当前始终置顶（点击取消置顶）"
                    : "当前普通层级不挡其他软件（点击始终置顶）"
                }
                className={`flex h-[26px] w-[26px] items-center justify-center rounded-full transition-colors cursor-pointer ${
                  pinned
                    ? "bg-[#007aff]/15 text-[#007aff]"
                    : circleBtnClass
                }`}
              >
                {pinned ? (
                  <Pin className="h-3 w-3" />
                ) : (
                  <PinOff className="h-3 w-3" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleOpenManager("settings")}
              title="打开全局设置与 PearUI 融合配置"
              className={`flex h-[26px] w-[26px] items-center justify-center rounded-full transition-colors cursor-pointer ${circleBtnClass}`}
            >
              <Settings className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* 轻提示 Toast */}
        {toast && (
          <div
            className={`mx-3 mt-2 rounded-[10px] px-2.5 py-1.5 text-[11px] font-medium ${
              toast.kind === "err"
                ? isLight
                  ? "bg-[#ff3b30]/12 text-[#d70015]"
                  : "bg-[#ff453a]/20 text-[#ff9f9a]"
                : toast.kind === "ok"
                  ? isLight
                    ? "bg-[#34c759]/14 text-[#1f7a37]"
                    : "bg-[#30d158]/20 text-[#7ae593]"
                  : isLight
                    ? "bg-[#007aff]/12 text-[#0055cc]"
                    : "bg-[#0a84ff]/20 text-[#8ec5ff]"
            }`}
          >
            {toast.text}
          </div>
        )}

        {/* 重复项一键清理条 */}
        {duplicateList.length > 0 && (
          <div
            className={`mx-3 mt-2 flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-[11px] ${
              isLight
                ? "bg-[#ff9500]/14 text-[#b25000]"
                : "bg-[#ff9f0a]/20 text-[#ffd08a]"
            }`}
          >
            <span>检测到 {duplicateList.length} 条重复项</span>
            <button
              type="button"
              onClick={() => void handleDeduplicate()}
              className="shrink-0 rounded-full bg-[#ff9500] px-2.5 py-0.5 text-[10px] font-medium text-white hover:bg-[#e68600] cursor-pointer"
            >
              一键去重
            </button>
          </div>
        )}

        {/* 主列表区：Apple Inset Grouped 圆角分组磨砂卡片 + 隐形细滚动条 */}
        <div className="pear-scroll flex-1 overflow-y-auto px-3 py-2.5">
          {showingProbe ? (
            <div className={`overflow-hidden p-3 ${groupCardClass}`}>
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Sparkles className="h-3.5 w-3.5 text-[#007aff]" />
                  <span>本机 AI 工具自动发现</span>
                </div>
                {enabledAccounts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowProbeInline(false)}
                    className={`text-[11px] hover:underline cursor-pointer ${subTextClass}`}
                  >
                    返回
                  </button>
                )}
              </div>

              {probing ? (
                <div
                  className={`flex items-center justify-center gap-2 py-8 text-xs ${subTextClass}`}
                >
                  <Loader2 className="h-4 w-4 animate-spin text-[#007aff]" />
                  正在扫描本机配置...
                </div>
              ) : detectedCount > 0 && probeData ? (
                <div className={`divide-y ${divideColorClass}`}>
                  {probeData.envVars.map((item) => (
                    <div
                      key={item.importSourceId}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium">
                          {item.label}
                        </p>
                        <p className={`truncate text-[10px] ${subTextClass}`}>
                          {item.maskedPreview} · {item.sourceNote}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={importingKey === item.importSourceId}
                        onClick={() => void handleQuickImportSecret(item)}
                        className="shrink-0 rounded-full bg-[#007aff] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#0066d6] disabled:opacity-50 cursor-pointer"
                      >
                        {importingKey === item.importSourceId ? "接入中" : "接入"}
                      </button>
                    </div>
                  ))}

                  {probeData.localTools.map((tool) => (
                    <div
                      key={tool.toolId}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium">
                          {tool.label}
                        </p>
                        <p className={`truncate text-[10px] ${subTextClass}`}>
                          {tool.detail}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={importingKey === tool.toolId}
                        onClick={() => void handleQuickImportTool(tool)}
                        className="shrink-0 rounded-full bg-[#007aff] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#0066d6] disabled:opacity-50 cursor-pointer"
                      >
                        {importingKey === tool.toolId ? "接入中" : "接入"}
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-8 text-center">
                  <FolderSearch
                    className={`mx-auto h-6 w-6 ${mutedTextClass}`}
                  />
                  <p className={`mt-2 text-xs ${subTextClass}`}>
                    暂未自动扫到已保存的配置
                  </p>
                  <button
                    type="button"
                    onClick={() => void bridge.openManagerWindow("overview")}
                    className="mt-3 rounded-full bg-[#007aff] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0066d6] cursor-pointer"
                  >
                    手动添加账号
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div
              className={`overflow-hidden divide-y ${divideColorClass} ${groupCardClass}`}
            >
              {enabledAccounts.map((acc) => {
                const provider = getProvider(acc.providerId).meta;
                const cfg = parseAccountConfig(acc.configJson);
                const snap = snapshots[acc.id];
                const payload = snap?.payload;
                const isErr = snap?.record.status === "error";
                const isBusy = refreshingIds.has(acc.id);
                const countdown =
                  payload?.kind === "quota"
                    ? formatCountdown(payload.resetAt)
                    : null;

                let isWarn = false;
                if (payload?.kind === "balance") {
                  if (
                    !payload.isAvailable ||
                    (typeof cfg.lowBalanceThreshold === "number" &&
                      payload.totalBalance <= cfg.lowBalanceThreshold)
                  ) {
                    isWarn = true;
                  }
                } else if (
                  payload?.kind === "quota" &&
                  typeof payload.usagePercent === "number" &&
                  typeof cfg.highUsagePercentThreshold === "number" &&
                  payload.usagePercent >= cfg.highUsagePercentThreshold
                ) {
                  isWarn = true;
                }

                const convertedHint =
                  payload?.kind === "balance" &&
                  payload.primaryCurrency.toUpperCase() !==
                    settings.displayCurrency
                    ? `≈ ${formatMoney(
                        convertCurrency(
                          payload.totalBalance,
                          payload.primaryCurrency,
                          settings.displayCurrency,
                          rates
                        ),
                        settings.displayCurrency
                      )}`
                    : null;

                return (
                  <div
                    key={acc.id}
                    className={`group px-3 py-2 transition-colors ${rowHoverClass}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full"
                          style={{
                            backgroundColor: `${provider.accentColor}22`,
                          }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: provider.accentColor }}
                          />
                        </span>
                        <span className="truncate text-[12px] font-medium tracking-[-0.01em]">
                          {acc.name}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {!isErr && payload && (
                          <span
                            className={`text-[13px] font-semibold tabular-nums tracking-[-0.01em] ${
                              isWarn
                                ? isLight
                                  ? "text-[#d97706]"
                                  : "text-[#ff9f0a]"
                                : ""
                            }`}
                          >
                            {payload.summaryText}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => void onRefreshOne(acc)}
                          disabled={isBusy}
                          title="刷新该项"
                          className={`rounded-full p-1 transition-opacity cursor-pointer ${
                            isBusy
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100"
                          } ${
                            isLight
                              ? "text-black/45 hover:bg-black/[0.07] hover:text-black"
                              : "text-white/50 hover:bg-white/[0.12] hover:text-white"
                          }`}
                        >
                          <RefreshCw
                            className={`h-2.5 w-2.5 ${isBusy ? "animate-spin text-[#007aff]" : ""}`}
                          />
                        </button>
                      </div>
                    </div>

                    {!isErr &&
                      payload?.kind === "quota" &&
                      typeof payload.usagePercent === "number" && (
                        <div
                          className={`mt-1.5 h-[4px] w-full overflow-hidden rounded-full ${trackBgClass}`}
                        >
                          <div
                            className={`h-full rounded-full transition-all ${
                              payload.usagePercent >= 90
                                ? "bg-[#ff3b30]"
                                : payload.usagePercent >= 75
                                  ? "bg-[#ff9500]"
                                  : "bg-[#007aff]"
                            }`}
                            style={{
                              width: `${Math.max(2, Math.min(100, payload.usagePercent))}%`,
                            }}
                          />
                        </div>
                      )}

                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                      {isErr ? (
                        <div className="flex min-w-0 flex-1 items-center justify-between gap-1.5">
                          <span className="flex min-w-0 items-center gap-1 truncate text-[#ff3b30]">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {snap?.record.errorMessage || "刷新失败"}
                            </span>
                          </span>
                          {acc.providerId === "qwen_token_plan" &&
                            /登录|过期|auth login/i.test(
                              snap?.record.errorMessage || ""
                            ) && (
                              <button
                                type="button"
                                onClick={() =>
                                  void bridge
                                    .openBailianReloginTerminal()
                                    .catch((err) =>
                                      showToast(
                                        "err",
                                        err instanceof Error
                                          ? err.message
                                          : String(err)
                                      )
                                    )
                                }
                                title="打开终端执行 bl auth login --console"
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#ff3b30]/14 px-2 py-0.5 text-[10px] font-medium text-[#d70015] hover:bg-[#ff3b30]/22 cursor-pointer"
                              >
                                <KeyRound className="h-2.5 w-2.5" />
                                去登录
                              </button>
                            )}
                        </div>
                      ) : !payload ? (
                        <span className={mutedTextClass}>点击刷新拉取数据</span>
                      ) : (
                        <>
                          <span className={`truncate text-[10.5px] ${subTextClass}`}>
                            {convertedHint
                              ? `${convertedHint} · ${payload.detailText || ""}`
                              : payload.detailText ||
                                (payload.kind === "quota"
                                  ? payload.periodLabel
                                  : "状态正常")}
                          </span>
                          {countdown && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-[1px] text-[10px] font-medium ${
                                isLight
                                  ? "bg-[#007aff]/10 text-[#0066d6]"
                                  : "bg-[#0a84ff]/18 text-[#64b5ff]"
                              }`}
                            >
                              <Clock className="h-2.5 w-2.5" />
                              {countdown}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 极简 macOS / PearUI 底栏 */}
        <div
          className={`flex items-center justify-between border-t px-3.5 py-2 text-[11px] ${dividerClass} ${subTextClass}`}
          onMouseDown={stopDrag}
        >
          <span className="truncate">更新 {formatRelativeTime(latestFetch)}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowProbeInline((prev) => {
                  const next = !prev;
                  if (next) void runAutoProbe();
                  return next;
                });
              }}
              className={`rounded-md px-1.5 py-0.5 font-medium transition-colors cursor-pointer ${
                isLight
                  ? "text-[#007aff] hover:bg-[#007aff]/10"
                  : "text-[#0a84ff] hover:bg-[#0a84ff]/15"
              }`}
            >
              {showProbeInline ? "返回" : "探测"}
            </button>
            <button
              type="button"
              onClick={() => void handleOpenManager("overview")}
              className={`rounded-md px-1.5 py-0.5 transition-colors cursor-pointer ${rowHoverClass}`}
            >
              管理
            </button>
            <button
              type="button"
              onClick={() =>
                void switchMode(isTopbarDropdown ? "desktop" : collapseTarget)
              }
              title={
                isTopbarDropdown
                  ? "切换为桌面常驻卡片模式"
                  : collapseTarget === "pearui_hidden"
                    ? "收起并融合到 PearUI 顶栏"
                    : "贴合到顶栏（点一下浮出）"
              }
              className={`rounded-md p-1 transition-colors cursor-pointer ${rowHoverClass}`}
            >
              {isTopbarDropdown ? (
                <Monitor className="h-3 w-3" />
              ) : (
                <LayoutPanelTop className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void bridge.quitApp()}
              className="rounded-md px-1.5 py-0.5 transition-colors hover:bg-[#ff3b30]/12 hover:text-[#ff3b30] cursor-pointer"
            >
              退出
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
