import { useCallback, useEffect, useRef, useState } from "react";
import { MainView } from "./components/MainView";
import { WidgetView } from "./components/WidgetView";
import { bridge } from "./services/bridge";
import { FALLBACK_RATES, loadExchangeRates } from "./services/exchangeRate";
import { syncPearuiIfEnabled } from "./services/pearui";
import {
  loadInitialBundle,
  refreshAllAccounts,
  refreshSingleAccount,
  removeAccountWithSecret,
  saveSettings,
} from "./services/store";
import {
  DEFAULT_SETTINGS,
  type AccountRecord,
  type AppSettings,
  type ExchangeRatesCache,
  type ParsedSnapshot,
} from "./types/quota";

export function App() {
  const viewMode =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("view") || "widget"
      : "widget";
  const isManager = viewMode === "manager";

  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, ParsedSnapshot>>({});
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [rates, setRates] = useState<ExchangeRatesCache>(FALLBACK_RATES);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set());

  const accountsRef = useRef(accounts);
  const snapshotsRef = useRef(snapshots);
  const settingsRef = useRef(settings);
  const ratesRef = useRef(rates);
  accountsRef.current = accounts;
  snapshotsRef.current = snapshots;
  settingsRef.current = settings;
  ratesRef.current = rates;

  const reloadFromDb = useCallback(async () => {
    const bundle = await loadInitialBundle();
    setAccounts(bundle.accounts);
    setSnapshots(bundle.snapshots);
    setSettings(bundle.settings);
    setRates(bundle.rates);
    if (!isManager) {
      void syncPearuiIfEnabled(
        bundle.accounts,
        bundle.snapshots,
        bundle.settings,
        bundle.rates
      );
    }
    return bundle;
  }, [isManager]);

  const handleRefreshAll = useCallback(async () => {
    if (refreshingAll) return;
    const latestAccounts = accountsRef.current;
    if (latestAccounts.length === 0) return;

    setRefreshingAll(true);
    try {
      const next = await refreshAllAccounts(
        latestAccounts,
        settingsRef.current,
        ratesRef.current
      );
      const merged = { ...snapshotsRef.current, ...next };
      snapshotsRef.current = merged;
      setSnapshots(merged);
      await syncPearuiIfEnabled(
        latestAccounts,
        merged,
        settingsRef.current,
        ratesRef.current
      );
      await bridge.notifyDataChanged();
    } finally {
      setRefreshingAll(false);
    }
  }, [refreshingAll]);

  const handleRefreshOne = useCallback(async (acc: AccountRecord) => {
    setRefreshingIds((prev) => new Set(prev).add(acc.id));
    try {
      const snap = await refreshSingleAccount(acc, settingsRef.current);
      const merged = { ...snapshotsRef.current, [acc.id]: snap };
      snapshotsRef.current = merged;
      setSnapshots(merged);
      await syncPearuiIfEnabled(
        accountsRef.current,
        merged,
        settingsRef.current,
        ratesRef.current
      );
      await bridge.notifyDataChanged();
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev);
        next.delete(acc.id);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    void reloadFromDb();
  }, [reloadFromDb]);

  // 监听托盘刷新事件和双窗口数据变更广播
  useEffect(() => {
    let unlistenRefresh: (() => void) | undefined;
    let unlistenChanged: (() => void) | undefined;

    bridge
      .onEvent("metor://request-refresh", () => {
        if (!isManager) {
          void handleRefreshAll();
        }
      })
      .then((fn) => {
        unlistenRefresh = fn;
      });

    bridge
      .onEvent("metor://data-changed", () => {
        void reloadFromDb();
      })
      .then((fn) => {
        unlistenChanged = fn;
      });

    return () => {
      unlistenRefresh?.();
      unlistenChanged?.();
    };
  }, [handleRefreshAll, isManager, reloadFromDb]);

  // 由常驻悬浮窗负责后台定时轮询，避免双窗口重复轮询
  useEffect(() => {
    if (isManager || settings.pollIntervalMinutes <= 0) return;
    const ms = settings.pollIntervalMinutes * 60 * 1000;
    const timer = window.setInterval(() => {
      if (accountsRef.current.length > 0) {
        void handleRefreshAll();
      }
    }, ms);
    return () => window.clearInterval(timer);
  }, [handleRefreshAll, isManager, settings.pollIntervalMinutes]);

  async function handleAccountSaved(saved: AccountRecord) {
    await reloadFromDb();
    await handleRefreshOne(saved);
    await bridge.notifyDataChanged();
  }

  async function handleAccountDeleted(acc: AccountRecord) {
    await removeAccountWithSecret(acc);
    await reloadFromDb();
    await bridge.notifyDataChanged();
  }

  async function handleImported() {
    const bundle = await reloadFromDb();
    if (bundle.accounts.length > 0) {
      setRefreshingAll(true);
      try {
        const next = await refreshAllAccounts(
          bundle.accounts,
          bundle.settings,
          bundle.rates
        );
        setSnapshots((prev) => ({ ...prev, ...next }));
        await bridge.notifyDataChanged();
      } finally {
        setRefreshingAll(false);
      }
    }
  }

  async function handleSaveSettings(next: AppSettings) {
    await saveSettings(next);
    settingsRef.current = next;
    setSettings(next);
    if (next.pearuiEnabled) {
      await syncPearuiIfEnabled(
        accountsRef.current,
        snapshotsRef.current,
        next,
        ratesRef.current
      );
    }
    await bridge.notifyDataChanged();
  }

  async function handleRefreshRates() {
    const fresh = await loadExchangeRates(settingsRef.current.proxyUrl, true);
    setRates(fresh);
  }

  if (isManager) {
    return (
      <MainView
        accounts={accounts}
        snapshots={snapshots}
        settings={settings}
        rates={rates}
        refreshingAll={refreshingAll}
        refreshingIds={refreshingIds}
        onRefreshAll={handleRefreshAll}
        onRefreshOne={handleRefreshOne}
        onAccountSaved={handleAccountSaved}
        onAccountDeleted={handleAccountDeleted}
        onImported={handleImported}
        onSaveSettings={handleSaveSettings}
        onRefreshRates={handleRefreshRates}
      />
    );
  }

  return (
    <WidgetView
      accounts={accounts}
      snapshots={snapshots}
      settings={settings}
      rates={rates}
      refreshingAll={refreshingAll}
      refreshingIds={refreshingIds}
      onRefreshAll={handleRefreshAll}
      onRefreshOne={handleRefreshOne}
      onImported={handleImported}
      onSaveSettings={handleSaveSettings}
    />
  );
}

export default App;
