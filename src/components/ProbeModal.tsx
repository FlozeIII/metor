import {
  CheckSquare,
  FolderSearch,
  KeyRound,
  Loader2,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { bridge } from "../services/bridge";
import { makeProbeAccountId, saveAccountWithSecret } from "../services/store";
import type { LocalProbeResult, ProviderId } from "../types/quota";

interface ProbeModalProps {
  isLight?: boolean;
  onClose: () => void;
  onImported: (count: number) => void;
}

interface CandidateItem {
  key: string;
  kind: "secret" | "tool";
  label: string;
  subText: string;
  providerId: ProviderId;
  importSourceId?: string;
  baseUrl?: string | null;
  sourceNote?: string;
  customDir?: string;
}

export function ProbeModal({
  isLight = true,
  onClose,
  onImported,
}: ProbeModalProps) {
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res: LocalProbeResult = await bridge.probeLocalEnvironment();
        if (!active) return;

        const items: CandidateItem[] = [];
        for (const env of res.envVars) {
          items.push({
            key: `secret:${env.importSourceId}`,
            kind: "secret",
            label: env.label,
            subText: `脱敏预览：${env.maskedPreview} · ${env.sourceNote}${
              env.baseUrl ? ` · ${env.baseUrl}` : ""
            }`,
            providerId: env.suggestedProvider,
            importSourceId: env.importSourceId,
            baseUrl: env.baseUrl,
            sourceNote: env.sourceNote,
          });
        }
        for (const tool of res.localTools) {
          items.push({
            key: `tool:${tool.toolId}`,
            kind: "tool",
            label: tool.label,
            subText: `${tool.detail} · 路径 ${tool.path}`,
            providerId: tool.suggestedProvider,
            customDir: tool.path,
          });
        }

        setCandidates(items);
        setSelectedKeys(new Set(items.map((i) => i.key)));
      } catch (err) {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  function toggle(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleImport() {
    const picked = candidates.filter((c) => selectedKeys.has(c.key));
    if (picked.length === 0) return;
    setImporting(true);
    setErrorMsg(null);
    let count = 0;

    try {
      for (const item of picked) {
        if (item.kind === "secret" && item.importSourceId) {
          const id = makeProbeAccountId(item.importSourceId);
          const secretRef = `secret_${id}`;
          const ok = await bridge.importDetectedSecret(
            item.importSourceId,
            secretRef
          );
          if (!ok) continue;
          await bridge.upsertAccount({
            id,
            name: item.label.split("（")[0],
            providerId: item.providerId,
            enabled: true,
            configJson: JSON.stringify({
              baseUrl: item.baseUrl || undefined,
              note: item.sourceNote,
              lowBalanceThreshold: item.providerId === "deepseek" ? 10 : 5,
            }),
            secretRef,
            sortOrder: 0,
          });
          count += 1;
        } else if (item.kind === "tool") {
          await saveAccountWithSecret({
            id: makeProbeAccountId(item.key),
            name: item.label
              .replace("本地用量", "")
              .replace("本地追踪", "")
              .trim(),
            providerId: item.providerId,
            enabled: true,
            config: {
              customDir: item.customDir,
              highUsagePercentThreshold: 85,
              windowBudgetUsd:
                item.providerId === "claude_code" ? 15 : undefined,
              dailyRequestLimit:
                item.providerId === "gemini_cli" ? 1000 : undefined,
              note: "本机只读探测自动导入",
            },
          });
          count += 1;
        }
      }
      await bridge.notifyDataChanged();
      onImported(count);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  const modalCls = isLight
    ? "border-slate-200 bg-white text-slate-800"
    : "border-slate-800 bg-slate-900 text-slate-100";
  const borderCls = isLight ? "border-slate-200/80" : "border-slate-800";
  const subCls = isLight ? "text-slate-500" : "text-slate-400";

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs ${
        isLight ? "bg-slate-900/25" : "bg-slate-950/80"
      }`}
    >
      <div
        className={`flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border shadow-2xl ${modalCls}`}
      >
        <div
          className={`flex items-center justify-between border-b px-5 py-4 ${borderCls}`}
        >
          <div className="flex items-center gap-2">
            <FolderSearch className="h-4 w-4 text-sky-600" />
            <h2 className="text-base font-semibold">本机 AI 配置自动探测</h2>
          </div>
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

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div
            className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
              isLight
                ? "border-slate-200/80 bg-slate-50 text-slate-600"
                : "border-slate-800 bg-slate-950/70 text-slate-400"
            }`}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
            <span>
              仅在你的授权下只读扫描常见 AI 环境变量与本机配置文件（DeepSeek / 硅基流动 / Kimi / Claude Code / Antigravity / Codex / Qwen Code / 百炼 Token Plan / Gemini）。勾选后密钥直接加密存入 Windows 凭据管理器。
            </span>
          </div>

          {loading ? (
            <div
              className={`flex items-center justify-center gap-2 py-10 text-sm ${subCls}`}
            >
              <Loader2 className="h-4 w-4 animate-spin text-sky-500" />
              正在扫描本机环境...
            </div>
          ) : errorMsg ? (
            <div
              className={`rounded-xl border p-3 text-xs ${
                isLight
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-rose-500/40 bg-rose-950/30 text-rose-300"
              }`}
            >
              {errorMsg}
            </div>
          ) : candidates.length === 0 ? (
            <div className={`py-10 text-center text-sm ${subCls}`}>
              <p>暂未探测到已配置的 AI 环境变量或本机 CLI 目录。</p>
              <p className="mt-1 text-xs opacity-80">
                你可以直接点击「添加账号」手动配置任意平台。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {candidates.map((item) => {
                const checked = selectedKeys.has(item.key);
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => toggle(item.key)}
                    className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      checked
                        ? isLight
                          ? "border-sky-300 bg-sky-50/70"
                          : "border-sky-500/60 bg-sky-500/10"
                        : isLight
                          ? "border-slate-200 bg-white hover:border-slate-300"
                          : "border-slate-800 bg-slate-950/50 hover:border-slate-700"
                    }`}
                  >
                    {checked ? (
                      <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                    ) : (
                      <Square className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm font-medium">
                        {item.kind === "secret" ? (
                          <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                        ) : (
                          <FolderSearch className="h-3.5 w-3.5 text-sky-600" />
                        )}
                        <span className="truncate">{item.label}</span>
                      </div>
                      <p className={`mt-0.5 break-all text-xs ${subCls}`}>
                        {item.subText}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div
          className={`flex items-center justify-end gap-2 border-t px-5 py-3.5 ${borderCls}`}
        >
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
            type="button"
            disabled={importing || selectedKeys.size === 0}
            onClick={handleImport}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40 cursor-pointer"
          >
            {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            导入已勾选 ({selectedKeys.size})
          </button>
        </div>
      </div>
    </div>
  );
}
