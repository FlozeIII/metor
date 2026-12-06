import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type {
  AccountConfig,
  AccountRecord,
  AppSettings,
  SnapshotPayload,
} from "../types/quota";
import { bridge, isTauriRuntime } from "./bridge";
import { formatMoney } from "./exchangeRate";

// 防止同一个账号短时间内反复弹告警（默认 2 小时冷却）
const lastAlertTimeMap = new Map<string, number>();
const ALERT_COOLDOWN_MS = 2 * 60 * 60 * 1000;

async function pushDesktopNotification(title: string, body: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const perm = await requestPermission();
      granted = perm === "granted";
    }
    if (granted) {
      sendNotification({ title, body });
    }
  } catch {
    // 忽略通知权限异常，不阻塞主流程
  }
}

async function pushWebhook(
  settings: AppSettings,
  title: string,
  body: string
): Promise<void> {
  const url = settings.webhookUrl.trim();
  if (!url) return;

  let payload: Record<string, unknown>;
  switch (settings.webhookType) {
    case "feishu":
      payload = {
        msg_type: "text",
        content: { text: `【${title}】\n${body}` },
      };
      break;
    case "dingtalk":
      payload = {
        msgtype: "text",
        text: { content: `【${title}】\n${body}` },
      };
      break;
    case "discord":
      payload = {
        content: `**${title}**\n${body}`,
      };
      break;
    default:
      payload = {
        source: "Metor",
        title,
        message: body,
        timestamp: new Date().toISOString(),
      };
      break;
  }

  try {
    await bridge.httpRequest({
      url,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      timeoutMs: 10000,
      proxyUrl: settings.proxyUrl,
    });
  } catch {
    // Webhook 失败不中断轮询
  }
}

export async function evaluateAndNotify(
  account: AccountRecord,
  config: AccountConfig,
  payload: SnapshotPayload,
  settings: AppSettings
): Promise<string | null> {
  let alertReason: string | null = null;

  if (payload.kind === "balance") {
    if (
      typeof config.lowBalanceThreshold === "number" &&
      config.lowBalanceThreshold >= 0 &&
      payload.totalBalance <= config.lowBalanceThreshold
    ) {
      alertReason = `${account.name} 当前余额 ${formatMoney(
        payload.totalBalance,
        payload.primaryCurrency
      )}，已低于提醒阈值 ${formatMoney(
        config.lowBalanceThreshold,
        payload.primaryCurrency
      )}。`;
    } else if (!payload.isAvailable) {
      alertReason = `${account.name} 账号余额已耗尽或不可用，请及时充值。`;
    }
  } else if (payload.kind === "quota") {
    if (
      typeof config.highUsagePercentThreshold === "number" &&
      typeof payload.usagePercent === "number" &&
      payload.usagePercent >= config.highUsagePercentThreshold
    ) {
      alertReason = `${account.name} ${payload.periodLabel}已使用 ${payload.usagePercent.toFixed(
        0
      )}%（阈值 ${config.highUsagePercentThreshold}%）。`;
    }
  }

  if (!alertReason) return null;

  const lastAt = lastAlertTimeMap.get(account.id) ?? 0;
  if (Date.now() - lastAt < ALERT_COOLDOWN_MS) {
    return alertReason;
  }
  lastAlertTimeMap.set(account.id, Date.now());

  const title = "Metor AI 额度提醒";
  if (settings.enableDesktopAlerts) {
    await pushDesktopNotification(title, alertReason);
  }
  if (settings.webhookUrl.trim()) {
    await pushWebhook(settings, title, alertReason);
  }
  return alertReason;
}

export async function sendTestWebhook(settings: AppSettings): Promise<void> {
  if (!settings.webhookUrl.trim()) {
    throw new Error("请先填写 Webhook 地址");
  }
  await pushWebhook(
    settings,
    "Metor 测试推送",
    "这是一条来自 Metor AI 额度仪表盘的测试通知，说明 Webhook 已连通。"
  );
}
