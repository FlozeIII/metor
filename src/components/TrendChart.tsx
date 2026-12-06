import { BarChart3 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { bridge, isTauriRuntime } from "../services/bridge";
import { parseSnapshot } from "../services/store";
import type { AccountRecord, ParsedSnapshot } from "../types/quota";

interface TrendChartProps {
  accounts: AccountRecord[];
  snapshots: Record<string, ParsedSnapshot>;
  selectedAccountId: string | null;
  onSelectAccount: (id: string) => void;
  isLight?: boolean;
}

export function TrendChart({
  accounts,
  snapshots,
  selectedAccountId,
  onSelectAccount,
  isLight = true,
}: TrendChartProps) {
  const activeId = selectedAccountId || accounts[0]?.id || null;
  const activeAccount = accounts.find((a) => a.id === activeId) ?? null;
  const activeSnap = activeId ? snapshots[activeId] : undefined;

  const [history, setHistory] = useState<ParsedSnapshot[]>([]);

  useEffect(() => {
    if (!activeId || !isTauriRuntime()) {
      setHistory([]);
      return;
    }
    let alive = true;
    bridge
      .listAccountHistory(activeId, 80)
      .then((list) => {
        if (alive) setHistory(list.map(parseSnapshot));
      })
      .catch(() => {
        if (alive) setHistory([]);
      });
    return () => {
      alive = false;
    };
  }, [activeId, activeSnap?.record.id]);

  const cardCls = isLight
    ? "border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
    : "border-slate-800 bg-slate-900/70";
  const subCls = isLight ? "text-slate-500" : "text-slate-400";
  const gridStroke = isLight ? "#e2e8f0" : "#1e293b";
  const axisStroke = isLight ? "#94a3b8" : "#64748b";
  const tooltipStyle = isLight
    ? {
        backgroundColor: "#ffffff",
        borderColor: "#e2e8f0",
        color: "#1e293b",
        borderRadius: "10px",
        fontSize: "12px",
        boxShadow: "0 4px 16px rgba(15,23,42,0.08)",
      }
    : {
        backgroundColor: "#0f172a",
        borderColor: "#334155",
        borderRadius: "10px",
        fontSize: "12px",
      };

  if (accounts.length === 0) {
    return (
      <div
        className={`flex flex-col items-center justify-center rounded-2xl border py-20 text-center ${cardCls}`}
      >
        <BarChart3 className={`h-10 w-10 ${subCls}`} />
        <p className="mt-3 text-sm font-medium">暂无可展示的趋势数据</p>
        <p className={`mt-1 text-xs ${subCls}`}>
          先在「总览」里添加至少一个 AI 账号，每次刷新都会自动沉淀本地历史快照。
        </p>
      </div>
    );
  }

  const dailySeries =
    activeSnap?.payload?.kind === "quota"
      ? activeSnap.payload.dailySeries
      : undefined;
  const isTokenMode =
    activeSnap?.payload?.kind === "quota" && activeSnap.payload.unit === "tokens";

  const balancePoints = history
    .filter((h) => h.record.status === "ok" && h.payload?.kind === "balance")
    .map((h) => {
      const p = h.payload!;
      return {
        time: new Date(h.record.fetchedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
        value: p.kind === "balance" ? p.totalBalance : 0,
      };
    });

  const quotaPoints = history
    .filter((h) => h.record.status === "ok" && h.payload?.kind === "quota")
    .map((h) => {
      const p = h.payload!;
      return {
        time: new Date(h.record.fetchedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
        value: p.kind === "quota" ? p.usedValue : 0,
      };
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {accounts.map((acc) => {
          const active = acc.id === activeId;
          return (
            <button
              key={acc.id}
              type="button"
              onClick={() => onSelectAccount(acc.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? isLight
                    ? "border-sky-300 bg-sky-50 text-sky-700"
                    : "border-sky-500/70 bg-sky-500/15 text-sky-200"
                  : isLight
                    ? "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    : "border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
            >
              {acc.name}
            </button>
          );
        })}
      </div>

      <div className={`rounded-2xl border p-5 ${cardCls}`}>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold">
              {activeAccount?.name} ·{" "}
              {dailySeries
                ? isTokenMode
                  ? "近 7 天消耗 Token 数"
                  : "近 7 天估算消耗（USD）"
                : activeSnap?.payload?.kind === "balance"
                  ? "历史余额变化曲线"
                  : "历史使用量快照"}
            </h3>
            <p className={`mt-0.5 text-xs ${subCls}`}>
              所有历史数据均保存在本机 SQLite，无需上传云端
            </p>
          </div>
          {activeSnap?.payload && (
            <span
              className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                isLight
                  ? "bg-sky-50 text-sky-700"
                  : "bg-slate-800 text-sky-300"
              }`}
            >
              当前：{activeSnap.payload.summaryText}
            </span>
          )}
        </div>

        <div className="h-72 w-full">
          {dailySeries && dailySeries.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis
                  dataKey="date"
                  stroke={axisStroke}
                  fontSize={11}
                  tickFormatter={(v: string) => v.slice(5)}
                />
                <YAxis stroke={axisStroke} fontSize={11} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar
                  dataKey={isTokenMode ? "tokens" : "costUsd"}
                  name={isTokenMode ? "消耗 Tokens" : "估算费用 (USD)"}
                  fill="#0284c7"
                  radius={[6, 6, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          ) : balancePoints.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={balancePoints}>
                <defs>
                  <linearGradient id="metorArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0284c7" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#0284c7" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis dataKey="time" stroke={axisStroke} fontSize={11} />
                <YAxis stroke={axisStroke} fontSize={11} />
                <Tooltip contentStyle={tooltipStyle} />
                <Area
                  type="monotone"
                  dataKey="value"
                  name="账户余额"
                  stroke="#0284c7"
                  strokeWidth={2}
                  fill="url(#metorArea)"
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : quotaPoints.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={quotaPoints}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis dataKey="time" stroke={axisStroke} fontSize={11} />
                <YAxis stroke={axisStroke} fontSize={11} />
                <Tooltip contentStyle={tooltipStyle} />
                <Area
                  type="monotone"
                  dataKey="value"
                  name="已用量"
                  stroke="#6366f1"
                  strokeWidth={2}
                  fill="#6366f1"
                  fillOpacity={0.16}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div
              className={`flex h-full items-center justify-center text-xs ${subCls}`}
            >
              当前账号还没有足够的历史快照，点击刷新几次后即可看到曲线
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
