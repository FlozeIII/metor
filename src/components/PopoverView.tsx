import { ExternalLink, Gauge, RefreshCw } from "lucide-react";
import { bridge } from "../services/bridge";
import { computeSummaryTotals, formatRelativeTime } from "../services/store";
import type {
  AccountRecord,
  AppSettings,
  ExchangeRatesCache,
  ParsedSnapshot,
} from "../types/quota";
import { QuotaCard } from "./QuotaCard";

interface PopoverViewProps {
  accounts: AccountRecord[];
  snapshots: Record<string, ParsedSnapshot>;
  settings: AppSettings;
  rates: ExchangeRatesCache;
  refreshingAll: boolean;
  onRefreshAll: () => void;
  onRefreshOne: (acc: AccountRecord) => void;
  refreshingIds: Set<string>;
}

export function PopoverView({
  accounts,
  snapshots,
  settings,
  rates,
  refreshingAll,
  onRefreshAll,
  onRefreshOne,
  refreshingIds,
}: PopoverViewProps) {
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const summary = computeSummaryTotals(accounts, snapshots, settings, rates);

  const latestFetch = Object.values(snapshots)
    .map((s) => s.record.fetchedAt)
    .sort()
    .at(-1);

  return (
    <div className="flex h-screen flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950 text-slate-100">
      {/* 顶部总览栏 */}
      <div className="border-b border-slate-800/90 bg-gradient-to-br from-slate-900 to-slate-950 px-4 py-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-cyan-500/20 text-cyan-400">
              <Gauge className="h-3.5 w-3.5" />
            </div>
            <span className="text-sm font-semibold tracking-tight">Metor</span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onRefreshAll}
              disabled={refreshingAll}
              title="刷新全部"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin text-cyan-400" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={() => void bridge.openManagerWindow("overview")}
              title="打开完整主面板"
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              主面板
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="mt-3 flex items-baseline justify-between">
          <div>
            <p className="text-[11px] text-slate-400">
              折算总余额（{settings.displayCurrency}）
            </p>
            <p className="mt-0.5 text-2xl font-bold tracking-tight text-slate-50">
              {summary.formattedTotal}
            </p>
          </div>
          <div className="text-right text-[11px] text-slate-400">
            <p>{enabledAccounts.length} 个监控中</p>
            {summary.errorCount > 0 && (
              <p className="text-rose-400">{summary.errorCount} 个异常</p>
            )}
          </div>
        </div>
      </div>

      {/* 卡片列表 */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {enabledAccounts.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm text-slate-300">尚未添加 AI 账号</p>
            <p className="mt-1 text-xs text-slate-500">
              打开主面板，一键探测本机配置或手动添加
            </p>
            <button
              type="button"
              onClick={() => void bridge.openManagerWindow("overview")}
              className="mt-3 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 cursor-pointer"
            >
              前往配置
            </button>
          </div>
        ) : (
          enabledAccounts.map((acc) => (
            <QuotaCard
              key={acc.id}
              account={acc}
              snapshot={snapshots[acc.id]}
              settings={settings}
              rates={rates}
              compact
              refreshing={refreshingIds.has(acc.id)}
              onRefresh={() => onRefreshOne(acc)}
            />
          ))
        )}
      </div>

      {/* 底部状态条 */}
      <div className="flex items-center justify-between border-t border-slate-800/80 px-4 py-2 text-[11px] text-slate-500">
        <span>上次更新：{formatRelativeTime(latestFetch)}</span>
        <button
          type="button"
          onClick={() => bridge.quitApp()}
          className="hover:text-slate-300 cursor-pointer"
        >
          退出
        </button>
      </div>
    </div>
  );
}
