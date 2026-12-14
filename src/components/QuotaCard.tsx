import {
  AlertTriangle,
  Clock,
  KeyRound,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { getProvider, parseAccountConfig } from "../providers/registry";
import { bridge } from "../services/bridge";
import { convertCurrency, formatMoney } from "../services/exchangeRate";
import { formatCountdown, formatRelativeTime } from "../services/store";
import type {
  AccountRecord,
  AppSettings,
  ExchangeRatesCache,
  ParsedSnapshot,
} from "../types/quota";

interface QuotaCardProps {
  account: AccountRecord;
  snapshot?: ParsedSnapshot;
  settings: AppSettings;
  rates: ExchangeRatesCache;
  refreshing?: boolean;
  compact?: boolean;
  onRefresh?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onSelectForChart?: () => void;
}

export function QuotaCard({
  account,
  snapshot,
  settings,
  rates,
  refreshing = false,
  compact = false,
  onRefresh,
  onEdit,
  onDelete,
  onSelectForChart,
}: QuotaCardProps) {
  const isLight = settings.widgetTheme !== "dark";
  const provider = getProvider(account.providerId).meta;
  const config = parseAccountConfig(account.configJson);
  const payload = snapshot?.payload;
  const isError = snapshot?.record.status === "error";

  let isWarning = false;
  if (payload?.kind === "balance") {
    if (
      !payload.isAvailable ||
      (typeof config.lowBalanceThreshold === "number" &&
        payload.totalBalance <= config.lowBalanceThreshold)
    ) {
      isWarning = true;
    }
  } else if (payload?.kind === "quota") {
    if (
      typeof payload.usagePercent === "number" &&
      typeof config.highUsagePercentThreshold === "number" &&
      payload.usagePercent >= config.highUsagePercentThreshold
    ) {
      isWarning = true;
    }
  }

  const convertedText =
    payload?.kind === "balance" &&
    payload.primaryCurrency.toUpperCase() !== settings.displayCurrency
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

  const countdown =
    payload?.kind === "quota" ? formatCountdown(payload.resetAt) : null;

  const cardBg = isError
    ? isLight
      ? "border-rose-200 bg-rose-50/70"
      : "border-rose-500/40 bg-rose-950/20"
    : isWarning
      ? isLight
        ? "border-amber-200 bg-amber-50/70"
        : "border-amber-500/40 bg-amber-950/15"
      : isLight
        ? "border-slate-200/85 bg-white hover:border-slate-300 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
        : "border-slate-800/90 bg-slate-900/75 hover:border-slate-700";

  const iconBtnCls = isLight
    ? "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
    : "text-slate-400 hover:bg-slate-800 hover:text-slate-100";

  const subCls = isLight ? "text-slate-500" : "text-slate-400";

  return (
    <div
      className={`group rounded-2xl border transition-colors ${cardBg} ${
        compact ? "p-3" : "p-4"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: provider.accentColor }}
            />
            <button
              type="button"
              onClick={onSelectForChart}
              className={`truncate text-left font-medium ${
                onSelectForChart
                  ? "hover:text-sky-600 cursor-pointer"
                  : ""
              } ${compact ? "text-sm" : "text-base"}`}
              title={account.name}
            >
              {account.name}
            </button>
            <span
              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] ${
                isLight
                  ? "bg-slate-100 text-slate-500"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              {provider.shortName}
            </span>
            {!account.enabled && (
              <span
                className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] ${
                  isLight
                    ? "bg-slate-100 text-slate-400"
                    : "bg-slate-800 text-slate-500"
                }`}
              >
                已停用
              </span>
            )}
          </div>
          {!compact && config.note && (
            <p className={`mt-0.5 truncate text-xs ${subCls}`}>{config.note}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              title="刷新该项"
              className={`rounded-lg p-1.5 disabled:opacity-40 cursor-pointer ${iconBtnCls}`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-sky-500" : ""}`}
              />
            </button>
          )}
          {!compact && onEdit && (
            <button
              type="button"
              onClick={onEdit}
              title="编辑配置"
              className={`rounded-lg p-1.5 cursor-pointer ${iconBtnCls}`}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {!compact && onDelete && (
            <button
              type="button"
              onClick={onDelete}
              title="删除账号"
              className={`rounded-lg p-1.5 cursor-pointer ${
                isLight
                  ? "text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  : "text-slate-400 hover:bg-rose-950/70 hover:text-rose-300"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 主数值区 */}
      <div className={compact ? "mt-2" : "mt-3"}>
        {isError ? (
          <div
            className={`flex items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-xs ${
              isLight
                ? "bg-rose-100/70 text-rose-700"
                : "bg-rose-950/40 text-rose-300"
            }`}
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="line-clamp-2">
                {snapshot?.record.errorMessage || "刷新失败"}
              </span>
            </div>
            {account.providerId === "qwen_token_plan" &&
              /登录|过期|auth login/i.test(
                snapshot?.record.errorMessage || ""
              ) && (
                <button
                  type="button"
                  onClick={() =>
                    void bridge.openBailianReloginTerminal().catch(() => {})
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500 cursor-pointer"
                >
                  <KeyRound className="h-3 w-3" />
                  去登录
                </button>
              )}
          </div>
        ) : !payload ? (
          <div className={`text-xs ${subCls}`}>尚未拉取数据，点击右上角刷新</div>
        ) : payload.kind === "balance" ? (
          <div>
            <div className="flex items-baseline gap-2">
              <span
                className={`font-semibold tabular-nums tracking-tight ${
                  isWarning
                    ? isLight
                      ? "text-amber-600"
                      : "text-amber-300"
                    : ""
                } ${compact ? "text-lg" : "text-2xl"}`}
              >
                {payload.summaryText}
              </span>
              {convertedText && (
                <span className={`text-xs ${subCls}`}>{convertedText}</span>
              )}
            </div>
            {payload.detailText && (
              <p className={`mt-1 truncate text-xs ${subCls}`}>
                {payload.detailText}
              </p>
            )}
          </div>
        ) : (
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`font-semibold tabular-nums tracking-tight ${
                  isWarning
                    ? isLight
                      ? "text-amber-600"
                      : "text-amber-300"
                    : ""
                } ${compact ? "text-base" : "text-xl"}`}
              >
                {payload.summaryText}
              </span>
              {typeof payload.usagePercent === "number" && (
                <span className={`text-xs font-medium ${subCls}`}>
                  {payload.usagePercent.toFixed(0)}%
                </span>
              )}
            </div>

            {typeof payload.usagePercent === "number" && (
              <div
                className={`mt-2 h-1.5 w-full overflow-hidden rounded-full ${
                  isLight ? "bg-slate-200/80" : "bg-slate-800"
                }`}
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    payload.usagePercent >= 90
                      ? "bg-rose-500"
                      : payload.usagePercent >= 75
                        ? "bg-amber-400"
                        : "bg-sky-500"
                  }`}
                  style={{
                    width: `${Math.max(2, Math.min(100, payload.usagePercent))}%`,
                  }}
                />
              </div>
            )}

            <div className={`mt-1.5 flex flex-wrap items-center justify-between gap-1 text-xs ${subCls}`}>
              <span className="truncate">
                {payload.detailText || payload.todaySummary || payload.periodLabel}
              </span>
              {countdown && (
                <span
                  className={`inline-flex shrink-0 items-center gap-1 text-[11px] ${
                    isLight ? "text-sky-600" : "text-sky-300"
                  }`}
                >
                  <Clock className="h-3 w-3" />
                  {countdown}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {!compact && (
        <div
          className={`mt-3 flex items-center justify-between border-t pt-2 text-[11px] ${
            isLight
              ? "border-slate-100 text-slate-400"
              : "border-slate-800/80 text-slate-500"
          }`}
        >
          <span>
            {payload?.kind === "quota"
              ? payload.sourceMode === "local_log"
                ? "来源：本机日志只读估算"
                : payload.sourceMode === "health_check"
                  ? "来源：接口健康检测"
                  : "来源：官方接口"
              : "来源：余额接口"}
          </span>
          <span>更新于 {formatRelativeTime(snapshot?.record.fetchedAt)}</span>
        </div>
      )}
    </div>
  );
}
